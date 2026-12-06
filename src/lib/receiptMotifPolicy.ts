import type { StorefrontLink } from "./receiptMarketObservation";
import type { CorrectionRow } from "./receiptUniverseCorrections";

// Owner-approved existing listings. An account, listing, product, or assortment change needs a new comparison.
const listings = [
  {key:"117400", id:"3359349", code:"50839073", account:"andy8010", supplier:"BAB5-1(48)"},
  {key:"117401", id:"3376496", code:"63458766", account:"buzz1237", supplier:""},
  {key:"117451", id:"3359471", code:"50839211", account:"andy80101", supplier:"BAB5-1(27)"},
];
export const motifs = ["해피토끼","헬로토끼","나뭇잎","아이러브유","트로피칼"];
export function motifListing(l:StorefrontLink) {
  return l.mall==="SMALL_00069" ? listings.find(a=>a.key===l.key && a.id===l.id && a.code===l.code && a.account===l.account) : undefined;
}
export function motifName(label:unknown) {
  return typeof label==="string" ? label.replace(/^모양\s*:\s*/,"").trim() : "";
}
export function equalMotifPolicy(r:CorrectionRow) {
  return r.motifPolicy==="equal-leaf" && !!motifListing(r.link) && r.codes.length===1 && r.codes[0]==="BAB5-1" &&
    r.details.length===motifs.length && motifs.every(name=>r.details.filter(d=>d.name===name &&
      d.barcode==="BAB5-1" && d.targetSurcharge===0 && d.offer===r.target && typeof d.available==="boolean").length===1);
}
