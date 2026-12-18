"use server";

import { db } from "@/db";
import { passagers, assignations } from "@/db/schema";
import { passagerSchema, CHAMPS_OBLIGATOIRES_IMPORT_CSV } from "@/lib/validation";
import { verifierContingentEntreprisePourAjoutPassagers } from "@/lib/rules";
import { ddmmyyyyVersIso } from "@/lib/dates";
import { and, eq, ne } from "drizzle-orm";
import { safeRevalidatePath as revalidatePath } from "@/lib/safe-revalidate";
import * as ExcelJS from "exceljs";

export async function creerPassager(formData: FormData) {
  const parsed = passagerSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0].message };
  }
  const data = parsed.data;

  const controle = await verifierContingentEntreprisePourAjoutPassagers({
    volId: data.volId,
    entrepriseId: data.entrepriseId,
    nbEngagementAAjouter: data.typeSiege === "Engagement" ? 1 : 0,
    nbFreeSaleAAjouter: data.typeSiege === "Free-sale" ? 1 : 0,
  });
  if (!controle.ok) return { error: controle.message };

  const conditionsDoublon = [
    eq(passagers.volId, data.volId),
    eq(passagers.nom, data.nom),
    eq(passagers.prenom, data.prenom),
    eq(passagers.dateNaissance, data.dateNaissance),
  ];
  // Si un numéro de document est fourni, on affine la détection de doublon
  // dessus ; sinon (document non saisi), on se base sur l'identité seule.
  if (data.numeroDocument) {
    conditionsDoublon.push(eq(passagers.numeroDocument, data.numeroDocument));
  }
  const [doublon] = await db
    .select()
    .from(passagers)
    .where(and(...conditionsDoublon));
  if (doublon) {
    return { error: "Ce passager est déjà enregistré sur ce vol (doublon)." };
  }

  await db.insert(passagers).values({
    ...data,
    numeroDocument: data.numeroDocument || null,
    numeroReservation: data.numeroReservation || null,
    dateEmissionDocument: data.dateEmissionDocument || null,
    dateExpirationDocument: data.dateExpirationDocument || null,
    seatRow: data.seatRow || null,
    excessBag: data.excessBag || null,
  });

  revalidatePath("/passagers");
  revalidatePath("/stocks");
  return { ok: true };
}

/**
 * Modification d'un passager existant depuis la fenêtre modale de l'écran
 * Passagers. Mêmes contrôles que la création (anti-surbooking, anti-doublon),
 * mais en excluant le passager lui-même des vérifications.
 */
export async function modifierPassager(id: number, formData: FormData) {
  const parsed = passagerSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0].message };
  }
  const data = parsed.data;

  const [existant] = await db.select().from(passagers).where(eq(passagers.id, id));
  if (!existant) return { error: "Passager introuvable." };

  // Contrôle de contingent uniquement si l'entreprise ou le type de siège
  // change (sinon le passager reste dans son enveloppe déjà comptée).
  const memeAffectation =
    existant.entrepriseId === data.entrepriseId && existant.typeSiege === data.typeSiege;
  if (!memeAffectation) {
    const controle = await verifierContingentEntreprisePourAjoutPassagers({
      volId: existant.volId,
      entrepriseId: data.entrepriseId,
      nbEngagementAAjouter: data.typeSiege === "Engagement" ? 1 : 0,
      nbFreeSaleAAjouter: data.typeSiege === "Free-sale" ? 1 : 0,
    });
    if (!controle.ok) return { error: controle.message };
  }

  const conditionsDoublon = [
    eq(passagers.volId, existant.volId),
    ne(passagers.id, id),
    eq(passagers.nom, data.nom),
    eq(passagers.prenom, data.prenom),
    eq(passagers.dateNaissance, data.dateNaissance),
  ];
  if (data.numeroDocument) {
    conditionsDoublon.push(eq(passagers.numeroDocument, data.numeroDocument));
  }
  const [doublon] = await db
    .select()
    .from(passagers)
    .where(and(...conditionsDoublon));
  if (doublon) {
    return { error: "Ce passager est déjà enregistré sur ce vol (doublon)." };
  }

  await db
    .update(passagers)
    .set({
      entrepriseId: data.entrepriseId,
      typeSiege: data.typeSiege,
      civilite: data.civilite,
      nom: data.nom,
      prenom: data.prenom,
      dateNaissance: data.dateNaissance,
      genre: data.genre,
      numeroReservation: data.numeroReservation || null,
      nationaliteCodePays: data.nationaliteCodePays,
      typeDocument: data.typeDocument,
      numeroDocument: data.numeroDocument || null,
      documentPaysEmissionCodePays: data.documentPaysEmissionCodePays,
      dateEmissionDocument: data.dateEmissionDocument || null,
      dateExpirationDocument: data.dateExpirationDocument || null,
      seatRow: data.seatRow || null,
      excessBag: data.excessBag || null,
      updatedAt: new Date(),
    })
    .where(eq(passagers.id, id));

  revalidatePath("/passagers");
  revalidatePath("/stocks");
  return { ok: true };
}

// Wrappers compatibles avec useActionState (signature (prevState, formData)).
export type PassagerActionState = { error?: string; ok?: boolean };
export async function creerPassagerAction(
  _prevState: PassagerActionState,
  formData: FormData
): Promise<PassagerActionState> {
  return creerPassager(formData);
}

export async function modifierPassagerAction(
  id: number,
  _prevState: PassagerActionState,
  formData: FormData
): Promise<PassagerActionState> {
  return modifierPassager(id, formData);
}

export type ImportActionState = { error?: string; ok?: boolean; nbImportes?: number };
export async function importerPassagersCsvAction(
  _prevState: ImportActionState,
  formData: FormData
): Promise<ImportActionState> {
  return importerPassagersCsv(formData);
}

export async function supprimerPassager(id: number) {
  await db.delete(passagers).where(eq(passagers.id, id));
  revalidatePath("/passagers");
  revalidatePath("/stocks");
  return { ok: true };
}

/**
 * 3.4 — Suppression en masse. Actions sensibles : appelées uniquement après
 * confirmation explicite côté client (avertissement + confirmation).
 */
export async function supprimerTousPassagersDuVol(
  volId: number
): Promise<{ ok: true; nbSupprimes: number } | { error: string }> {
  const resultat = await db.delete(passagers).where(eq(passagers.volId, volId)).returning();
  revalidatePath("/passagers");
  revalidatePath("/stocks");
  return { ok: true, nbSupprimes: resultat.length };
}

export async function supprimerPassagersDuVolPourEntreprise(
  volId: number,
  entrepriseId: number
): Promise<{ ok: true; nbSupprimes: number } | { error: string }> {
  const resultat = await db
    .delete(passagers)
    .where(and(eq(passagers.volId, volId), eq(passagers.entrepriseId, entrepriseId)))
    .returning();
  revalidatePath("/passagers");
  revalidatePath("/stocks");
  return { ok: true, nbSupprimes: resultat.length };
}

/** Convertit une valeur de cellule (texte ou nombre) en texte propre. */
function texteCellule(valeur: unknown): string {
  if (valeur == null) return "";
  if (valeur instanceof Date) return valeur.toString();
  return String(valeur).trim();
}

/** Convertit une cellule de date Excel (objet Date ou texte JJ/MM/AAAA) en ISO (yyyy-mm-dd). */
function dateCelluleVersIso(valeur: unknown): string | null {
  if (valeur == null || valeur === "") return null;
  if (valeur instanceof Date) {
    const annee = valeur.getFullYear();
    const mois = String(valeur.getMonth() + 1).padStart(2, "0");
    const jour = String(valeur.getDate()).padStart(2, "0");
    return `${annee}-${mois}-${jour}`;
  }
  return ddmmyyyyVersIso(String(valeur));
}

type LigneImport = Record<string, unknown>;

/**
 * 7. Import Excel (.xlsx) — toutes les colonnes du fichier modèle sont
 * acceptées ; seuls les champs obligatoires (CHAMPS_OBLIGATOIRES_IMPORT_CSV)
 * sont requis. Rejet total du fichier en cas d'erreur, avec message
 * précisant ligne, champ et nature du problème.
 */
export async function importerPassagersCsv(formData: FormData) {
  const volId = Number(formData.get("volId"));
  const entrepriseId = Number(formData.get("entrepriseId"));
  const fichier = formData.get("fichier") as File | null;

  if (!volId || !entrepriseId) return { error: "Vol et entreprise requis." };
  if (!fichier || fichier.size === 0) return { error: "Aucun fichier sélectionné." };

  let lignes: LigneImport[];
  try {
    const buffer = Buffer.from(await fichier.arrayBuffer());
    const classeur = new ExcelJS.Workbook();
    await classeur.xlsx.load(buffer as unknown as ArrayBuffer);
    const feuille = classeur.worksheets[0];
    if (!feuille) return { error: "Le fichier Excel ne contient aucune feuille." };

    const entetes: string[] = [];
    feuille.getRow(1).eachCell({ includeEmpty: true }, (cell, colNumber) => {
      entetes[colNumber - 1] = String(cell.value ?? "").trim();
    });

    lignes = [];
    feuille.eachRow((row, numeroLigne) => {
      if (numeroLigne === 1) return; // ligne d'en-tête
      const ligne: LigneImport = {};
      let ligneVide = true;
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        const entete = entetes[colNumber - 1];
        if (!entete) return;
        const valeur = cell.value;
        ligne[entete] = valeur instanceof Date ? valeur : (valeur ?? "");
        if (valeur !== null && valeur !== undefined && valeur !== "") ligneVide = false;
      });
      if (!ligneVide) lignes.push(ligne);
    });
  } catch {
    return { error: "Impossible de lire le fichier : ce n'est pas un fichier Excel (.xlsx) valide." };
  }

  if (lignes.length === 0) return { error: "Le fichier ne contient aucune ligne de données." };

  const erreurs: string[] = [];
  const aInserer: (typeof passagers.$inferInsert)[] = [];
  const vus = new Set<string>(); // anti-doublon interne au fichier

  let nbEngagementFichier = 0;
  let nbFreeSaleFichier = 0;

  lignes.forEach((ligneBrute, index) => {
    const numeroLigne = index + 2; // +1 pour l'en-tête, +1 pour un index base 1
    const ligne: Record<string, string> = {};
    for (const cle of Object.keys(ligneBrute)) {
      ligne[cle] = texteCellule(ligneBrute[cle]);
    }

    for (const champ of CHAMPS_OBLIGATOIRES_IMPORT_CSV) {
      if (!ligne[champ] || ligne[champ].trim() === "") {
        erreurs.push(`Ligne ${numeroLigne}, champ "${champ}" : valeur obligatoire manquante.`);
      }
    }
    if (ligne.SeatType && !["Engagement", "Free-sale"].includes(ligne.SeatType.trim())) {
      erreurs.push(
        `Ligne ${numeroLigne}, champ "SeatType" : valeur "${ligne.SeatType}" invalide (attendu Engagement ou Free-sale).`
      );
    }
    if (ligne.CivilityCode && !["MR", "MRS", "MME"].includes(ligne.CivilityCode.trim())) {
      erreurs.push(
        `Ligne ${numeroLigne}, champ "CivilityCode" : valeur "${ligne.CivilityCode}" invalide (attendu MR, MRS ou MME).`
      );
    }
    if (ligne.Gender && !["M", "F"].includes(ligne.Gender.trim())) {
      erreurs.push(
        `Ligne ${numeroLigne}, champ "Gender" : valeur "${ligne.Gender}" invalide (attendu M ou F).`
      );
    }

    const dateNaissance = dateCelluleVersIso(ligneBrute.BirthDate);
    if (ligne.BirthDate && !dateNaissance) {
      erreurs.push(
        `Ligne ${numeroLigne}, champ "BirthDate" : format de date invalide ("${ligne.BirthDate}", attendu JJ/MM/AAAA).`
      );
    }
    const dateExpiration = dateCelluleVersIso(ligneBrute.DocumentExpiryDate);
    if (ligne.DocumentExpiryDate && !dateExpiration) {
      erreurs.push(
        `Ligne ${numeroLigne}, champ "DocumentExpiryDate" : format de date invalide ("${ligne.DocumentExpiryDate}", attendu JJ/MM/AAAA).`
      );
    }
    let dateEmission: string | null = null;
    if (ligne.DocumentIssuanceDate && ligne.DocumentIssuanceDate.trim() !== "") {
      dateEmission = dateCelluleVersIso(ligneBrute.DocumentIssuanceDate);
      if (!dateEmission) {
        erreurs.push(
          `Ligne ${numeroLigne}, champ "DocumentIssuanceDate" : format de date invalide ("${ligne.DocumentIssuanceDate}", attendu JJ/MM/AAAA).`
        );
      }
    }

    if (
      ligne.NationalityCountryCode &&
      ligne.NationalityCountryCode.trim().length !== 2
    ) {
      erreurs.push(
        `Ligne ${numeroLigne}, champ "NationalityCountryCode" : code pays ISO à 2 lettres attendu ("${ligne.NationalityCountryCode}").`
      );
    }
    if (
      ligne.DocumentIssuingCountryCode &&
      ligne.DocumentIssuingCountryCode.trim().length !== 2
    ) {
      erreurs.push(
        `Ligne ${numeroLigne}, champ "DocumentIssuingCountryCode" : code pays ISO à 2 lettres attendu ("${ligne.DocumentIssuingCountryCode}").`
      );
    }

    // Anti-doublon interne au fichier (même vol) : nom+prénom+naissance+n°document
    const cleDoublon = `${ligne.Surname}|${ligne.Firstname}|${ligne.BirthDate}|${ligne.DocumentNumber || ""}`;
    if (vus.has(cleDoublon)) {
      erreurs.push(
        `Ligne ${numeroLigne} : passager en double dans le fichier (déjà présent à une ligne précédente pour ce vol).`
      );
    }
    vus.add(cleDoublon);

    if (ligne.SeatType?.trim() === "Engagement") nbEngagementFichier += 1;
    if (ligne.SeatType?.trim() === "Free-sale") nbFreeSaleFichier += 1;

    if (erreurs.length === 0) {
      aInserer.push({
        volId,
        entrepriseId,
        typeSiege: ligne.SeatType.trim() as "Engagement" | "Free-sale",
        civilite: ligne.CivilityCode.trim() as "MR" | "MRS" | "MME",
        nom: ligne.Surname.trim(),
        prenom: ligne.Firstname.trim(),
        // Les 3 champs ci-dessous sont optionnels à l'import (demande
        // utilisateur, 2026) : null si absents du fichier plutôt qu'une
        // chaîne vide, pour respecter les colonnes nullable/FK en base.
        dateNaissance,
        genre: ligne.Gender.trim() as "M" | "F",
        numeroReservation: ligne.BookingNumber?.trim() || null,
        nationaliteCodePays: ligne.NationalityCountryCode
          ? ligne.NationalityCountryCode.trim().toUpperCase()
          : null,
        typeDocument: (ligne.DocumentType?.trim() as "PP" | "CNI") || "PP",
        numeroDocument: ligne.DocumentNumber?.trim() || null,
        documentPaysEmissionCodePays: ligne.DocumentIssuingCountryCode
          ? ligne.DocumentIssuingCountryCode.trim().toUpperCase()
          : null,
        dateEmissionDocument: dateEmission,
        dateExpirationDocument: dateExpiration,
        seatRow: ligne.SeatRow?.trim() || null,
        excessBag: null,
      });
    }
  });

  // Anti-doublon contre les passagers déjà en base sur ce vol, pour une AUTRE
  // entreprise uniquement : les passagers de CETTE entreprise sur ce vol
  // seront de toute façon remplacés par l'import (cf. plus bas), donc ils ne
  // constituent pas un doublon à signaler.
  if (erreurs.length === 0) {
    for (const [i, p] of aInserer.entries()) {
      const conditions = [
        eq(passagers.volId, volId),
        ne(passagers.entrepriseId, entrepriseId),
        eq(passagers.nom, p.nom),
        eq(passagers.prenom, p.prenom),
      ];
      // Date de naissance et n° document désormais tous deux optionnels à
      // l'import : on n'affine la détection de doublon dessus que si
      // renseignés, sinon on se base sur nom+prénom seuls (même logique que
      // le n° document déjà optionnel auparavant).
      if (p.dateNaissance) {
        conditions.push(eq(passagers.dateNaissance, p.dateNaissance));
      }
      if (p.numeroDocument) {
        conditions.push(eq(passagers.numeroDocument, p.numeroDocument));
      }
      const [existant] = await db
        .select()
        .from(passagers)
        .where(and(...conditions));
      if (existant) {
        erreurs.push(
          `Ligne ${i + 2} : passager "${p.nom} ${p.prenom}" déjà enregistré sur ce vol.`
        );
      }
    }
  }

  if (erreurs.length > 0) {
    return {
      error: `Fichier rejeté (${erreurs.length} erreur(s)) :\n${erreurs.slice(0, 30).join("\n")}${
        erreurs.length > 30 ? `\n... et ${erreurs.length - 30} autre(s) erreur(s).` : ""
      }`,
    };
  }

  // 2.3/cinématique — l'import REMPLACE tous les passagers de cette entreprise
  // sur ce vol (importés ou saisis manuellement au préalable). Le contrôle de
  // contingent porte donc sur le contenu du fichier seul, pas en addition des
  // passagers déjà enregistrés (ils seront supprimés).
  const [assignationCible] = await db
    .select()
    .from(assignations)
    .where(and(eq(assignations.volId, volId), eq(assignations.entrepriseId, entrepriseId)));
  if (!assignationCible) {
    return { error: "Fichier rejeté : aucun contingent n'est assigné à cette entreprise sur ce vol." };
  }
  if (nbEngagementFichier > assignationCible.nbEngagementTotal) {
    return {
      error: `Fichier rejeté : contingent engagement dépassé (${assignationCible.nbEngagementTotal} siège(s) attribué(s), ${nbEngagementFichier} dans le fichier).`,
    };
  }
  if (nbFreeSaleFichier > assignationCible.nbFreeSaleTotal) {
    return {
      error: `Fichier rejeté : contingent free-sale dépassé (${assignationCible.nbFreeSaleTotal} siège(s) attribué(s), ${nbFreeSaleFichier} dans le fichier).`,
    };
  }

  await db.transaction(async (tx) => {
    // Réinitialise tous les passagers de cette entreprise sur ce vol (importés
    // ET saisis manuellement), avant d'insérer la nouvelle liste.
    await tx
      .delete(passagers)
      .where(and(eq(passagers.volId, volId), eq(passagers.entrepriseId, entrepriseId)));
    await tx.insert(passagers).values(aInserer);
  });

  revalidatePath("/passagers");
  revalidatePath("/stocks");
  return { ok: true, nbImportes: aInserer.length };
}
