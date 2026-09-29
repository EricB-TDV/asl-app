import {
  calculerVuesParEntreprise,
  VueParDirection,
  lireParametresFinanciers,
  calculerVentesCumuleesADate,
} from "@/lib/statistiques";
import { isoVersDdmmyyyy } from "@/lib/dates";
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";

/**
 * Maquette validée : Aller et Retour sur un même onglet (bleu / orange pour
 * distinguer les deux sens), total par colonne sous chaque tableau, et le
 * bilan financier (calcul à la date du jour) en dessous, sur le même onglet.
 */
const COULEUR_ALLER_HEADER = "FF2563EB"; // bleu-600
const COULEUR_ALLER_BANDEAU = "FFEFF6FF"; // bleu-50
const COULEUR_ALLER_TEXTE = "FF1E3A8A"; // bleu-900
const COULEUR_RETOUR_HEADER = "FFD97706"; // amber-600
const COULEUR_RETOUR_BANDEAU = "FFFFFBEB"; // amber-50
const COULEUR_RETOUR_TEXTE = "FF92400E"; // amber-800
const ZEBRA = "FFF8FAFC"; // slate-50
const TOTAL_FOND = "FFE2E8F0"; // slate-200 (ligne de total par colonne)
const BILAN_HEADER = "FF1E293B"; // slate-800 (même famille que la barre de nav de l'appli)
const RESULTAT_FOND = "FFF1F5F9"; // slate-100
const VERT = "FF16A34A";
const ROUGE = "FFDC2626";

const BORDURE: Partial<ExcelJS.Border> = { style: "thin", color: { argb: "FFE2E8F0" } };
const BORDURES_CELLULE = { top: BORDURE, bottom: BORDURE, left: BORDURE, right: BORDURE };

const LIGNES_BILAN_INITIALES = [
  { cle: "coutsAsl" as const, label: "Coûts ASL" },
  { cle: "revisionCarburant" as const, label: "Révision carburant" },
  { cle: "apportMauritanie" as const, label: "Apport Mauritanie" },
  { cle: "fraisAdministratifs" as const, label: "Frais administratifs" },
  { cle: "fraisAeroportMauritanie" as const, label: "Frais aéroport Mauritanie" },
];

function fmtEur(n: number): string {
  return `${Math.round(n).toLocaleString("fr-FR")} €`;
}

function styleEntete(cell: ExcelJS.Cell, couleurFond: string) {
  cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: couleurFond } };
  cell.alignment = { horizontal: "center", vertical: "middle" };
  cell.border = BORDURES_CELLULE;
}

function styleCellule(cell: ExcelJS.Cell, zebre: boolean, alignDroite = true) {
  cell.border = BORDURES_CELLULE;
  if (alignDroite) cell.alignment = { horizontal: "right" };
  if (zebre) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: ZEBRA } };
}

/**
 * Bandeau de titre au-dessus d'un tableau (Aller / Retour) : coloré sur toute
 * la largeur du tableau, le libellé n'apparaissant que dans la première
 * cellule.
 */
function ecrireBandeauTitre(
  ws: ExcelJS.Worksheet,
  colDebut: number,
  colFin: number,
  valeur: string,
  fond: string,
  texte: string
) {
  for (let c = colDebut; c <= colFin; c++) {
    const cell = ws.getCell(1, c);
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fond } };
    cell.border = BORDURES_CELLULE;
    if (c === colDebut) {
      cell.value = valeur;
      cell.font = { bold: true, size: 12, color: { argb: texte } };
      cell.alignment = { vertical: "middle" };
    }
  }
}

function ecrireEntetesColonnes(
  ws: ExcelJS.Worksheet,
  colDebut: number,
  entreprises: string[],
  couleur: string
) {
  const entetes = ["Date", ...entreprises, "Total", "Stock", "Reste", "%"];
  entetes.forEach((texte, i) => {
    const cell = ws.getCell(2, colDebut + i);
    cell.value = texte;
    styleEntete(cell, couleur);
  });
}

/** Écrit un tableau Aller ou Retour complet (en-têtes, lignes, total par colonne). Retourne la ligne du total. */
function ecrireBlocDirection(
  ws: ExcelJS.Worksheet,
  colDebut: number,
  titre: string,
  vue: VueParDirection,
  mode: "engages" | "reels",
  couleurHeader: string,
  couleurBandeau: string,
  couleurTexte: string
): number {
  const nbEntreprises = vue.entreprises.length;
  const colFin = colDebut + nbEntreprises + 4; // Date + entreprises + Total/Stock/Reste/%

  ecrireBandeauTitre(ws, colDebut, colFin, titre, couleurBandeau, couleurTexte);
  ecrireEntetesColonnes(ws, colDebut, vue.entreprises, couleurHeader);

  vue.lignes.forEach((l, idx) => {
    const row = 3 + idx;
    const zebre = idx % 2 === 1;
    const cellDate = ws.getCell(row, colDebut);
    cellDate.value = isoVersDdmmyyyy(l.date);
    styleCellule(cellDate, zebre, false);

    if (l.volId === null) {
      // Case vide : aucun vol dans ce sens à cette date (alignement avec l'autre sens).
      for (let i = 1; i <= nbEntreprises + 4; i++) {
        styleCellule(ws.getCell(row, colDebut + i), zebre);
      }
      return;
    }

    const parEntreprise = mode === "engages" ? l.engages : l.reels;
    const total = mode === "engages" ? l.totalEngages : l.totalReels;
    const reste = mode === "engages" ? l.resteEngages : l.resteReels;
    const taux = mode === "engages" ? l.tauxEngages : l.tauxReels;

    vue.entreprises.forEach((code, i) => {
      const cell = ws.getCell(row, colDebut + 1 + i);
      cell.value = parEntreprise[code] ?? 0;
      styleCellule(cell, zebre);
    });
    const cTotal = ws.getCell(row, colDebut + 1 + nbEntreprises);
    cTotal.value = total;
    cTotal.font = { bold: true };
    styleCellule(cTotal, zebre);
    const cStock = ws.getCell(row, colDebut + 2 + nbEntreprises);
    cStock.value = l.stock ?? "";
    styleCellule(cStock, zebre);
    const cReste = ws.getCell(row, colDebut + 3 + nbEntreprises);
    cReste.value = reste ?? "";
    styleCellule(cReste, zebre);
    const cTaux = ws.getCell(row, colDebut + 4 + nbEntreprises);
    cTaux.value = taux != null ? `${Math.round(taux * 100)} %` : "";
    styleCellule(cTaux, zebre);
  });

  // Total par colonne : somme des lignes ayant effectivement un vol dans ce sens.
  const rowTotal = 3 + vue.lignes.length;
  const lignesUtiles = vue.lignes.filter((l) => l.volId !== null);

  const cLabel = ws.getCell(rowTotal, colDebut);
  cLabel.value = "Total";
  cLabel.font = { bold: true };
  cLabel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TOTAL_FOND } };
  cLabel.border = BORDURES_CELLULE;

  const sommeParEntreprise = vue.entreprises.map((code) =>
    lignesUtiles.reduce((s, l) => s + ((mode === "engages" ? l.engages : l.reels)[code] ?? 0), 0)
  );
  const sommeTotal = lignesUtiles.reduce(
    (s, l) => s + (mode === "engages" ? l.totalEngages : l.totalReels),
    0
  );
  const sommeStock = lignesUtiles.reduce((s, l) => s + (l.stock ?? 0), 0);
  const sommeReste = lignesUtiles.reduce(
    (s, l) => s + (mode === "engages" ? l.resteEngages ?? 0 : l.resteReels ?? 0),
    0
  );
  const tauxGlobal = sommeStock > 0 ? Math.round((sommeTotal / sommeStock) * 100) : null;

  const valeurs: (string | number)[] = [
    ...sommeParEntreprise,
    sommeTotal,
    sommeStock,
    sommeReste,
    tauxGlobal != null ? `${tauxGlobal} %` : "",
  ];
  valeurs.forEach((v, i) => {
    const cell = ws.getCell(rowTotal, colDebut + 1 + i);
    cell.value = v;
    cell.font = { bold: true };
    cell.alignment = { horizontal: "right" };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TOTAL_FOND } };
    cell.border = BORDURES_CELLULE;
  });

  return rowTotal;
}

export async function GET(request: NextRequest) {
  const mode = request.nextUrl.searchParams.get("mode");
  if (mode !== "engages" && mode !== "reels") {
    return new Response("Paramètre mode requis (engages | reels).", { status: 400 });
  }

  const { aller, retour } = await calculerVuesParEntreprise();

  const parametres = await lireParametresFinanciers();
  const aujourdHui = new Date().toISOString().slice(0, 10);
  const ventesADate = await calculerVentesCumuleesADate(aujourdHui);
  const sommeValeursInitiales =
    (parametres.coutsAsl ?? 0) +
    (parametres.revisionCarburant ?? 0) +
    (parametres.apportMauritanie ?? 0) +
    (parametres.fraisAdministratifs ?? 0) +
    (parametres.fraisAeroportMauritanie ?? 0);
  const resultatADate = sommeValeursInitiales + ventesADate;

  const workbook = new ExcelJS.Workbook();
  const nomOnglet = mode === "engages" ? "Sièges engagés" : "Sièges réels";
  const ws = workbook.addWorksheet(nomOnglet, { views: [{ state: "frozen", ySplit: 2 }] });

  const colAllerDebut = 1;
  const colAllerFin = colAllerDebut + aller.entreprises.length + 4;
  const colRetourDebut = colAllerFin + 2; // une colonne d'écart entre les deux tableaux

  const rowTotalAller = ecrireBlocDirection(
    ws,
    colAllerDebut,
    "Aller (CDG → ATR)",
    aller,
    mode,
    COULEUR_ALLER_HEADER,
    COULEUR_ALLER_BANDEAU,
    COULEUR_ALLER_TEXTE
  );
  const rowTotalRetour = ecrireBlocDirection(
    ws,
    colRetourDebut,
    "Retour (ATR → CDG)",
    retour,
    mode,
    COULEUR_RETOUR_HEADER,
    COULEUR_RETOUR_BANDEAU,
    COULEUR_RETOUR_TEXTE
  );
  const colRetourFin = colRetourDebut + retour.entreprises.length + 4;

  // ---- Bilan financier (même onglet, en dessous) — calcul à la date du jour.
  // Titre sur 2 lignes non fusionnées ("Bilan financier" / "au JJ/MM/AAAA"),
  // une seule cellule stylée par ligne (pas de bandeau étendu sur des
  // cellules vides).
  const ligneTitre1 = Math.max(rowTotalAller, rowTotalRetour) + 2;
  const ligneTitre2 = ligneTitre1 + 1;

  function ecrireLigneTitreBilan(row: number, texte: string) {
    const cell = ws.getCell(row, 1);
    cell.value = texte;
    cell.font = { bold: true, size: 12, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BILAN_HEADER } };
    cell.alignment = { vertical: "middle" };
    cell.border = BORDURES_CELLULE;
  }
  ecrireLigneTitreBilan(ligneTitre1, "Bilan financier");
  ecrireLigneTitreBilan(ligneTitre2, `au ${isoVersDdmmyyyy(aujourdHui)}`);

  const ligneDebutValeurs = ligneTitre2 + 1;
  const lignesBilan: [string, number][] = [
    ...LIGNES_BILAN_INITIALES.map(
      (l) => [l.label, parametres[l.cle] ?? 0] as [string, number]
    ),
    ["Ventes réalisées", ventesADate],
  ];
  lignesBilan.forEach(([label, valeur], i) => {
    const row = ligneDebutValeurs + i;
    const cLabel = ws.getCell(row, 1);
    cLabel.value = label;
    cLabel.border = BORDURES_CELLULE;
    const cVal = ws.getCell(row, 2);
    cVal.value = fmtEur(valeur);
    cVal.alignment = { horizontal: "right" };
    cVal.font = { color: { argb: valeur > 0 ? VERT : valeur < 0 ? ROUGE : "FF334155" } };
    cVal.border = BORDURES_CELLULE;
  });

  const rowResultat = ligneDebutValeurs + lignesBilan.length;
  const cLabelR = ws.getCell(rowResultat, 1);
  cLabelR.value = "Résultat financier";
  cLabelR.font = { bold: true };
  cLabelR.fill = { type: "pattern", pattern: "solid", fgColor: { argb: RESULTAT_FOND } };
  cLabelR.border = BORDURES_CELLULE;
  const cValR = ws.getCell(rowResultat, 2);
  cValR.value = fmtEur(resultatADate);
  cValR.font = { bold: true, color: { argb: resultatADate < 0 ? ROUGE : VERT } };
  cValR.alignment = { horizontal: "right" };
  cValR.fill = { type: "pattern", pattern: "solid", fgColor: { argb: RESULTAT_FOND } };
  cValR.border = BORDURES_CELLULE;

  // Autofit : largeur de chaque colonne = longueur max de son contenu
  // (en-têtes compris), avec un minimum.
  for (let c = 1; c <= colRetourFin; c++) {
    let maxLen = 0;
    ws.getColumn(c).eachCell({ includeEmpty: false }, (cell) => {
      const texte = cell.text ?? String(cell.value ?? "");
      if (texte.length > maxLen) maxLen = texte.length;
    });
    ws.getColumn(c).width = Math.max(maxLen + 2, 6);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const suffixe = mode === "engages" ? "sieges_engages" : "sieges_reels";

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="statistiques_${suffixe}_${new Date()
        .toISOString()
        .slice(0, 10)}.xlsx"`,
    },
  });
}
