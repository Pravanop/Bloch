// Element data: symbol, CPK/Jmol colour, covalent radius (Cordero 2008, Å)
const RAW = `
H FFFFFF 0.31|He D9FFFF 0.28|Li CC80FF 1.28|Be C2FF00 0.96|B FFB5B5 0.84|C 909090 0.76|N 3050F8 0.71|O FF0D0D 0.66|F 90E050 0.57|Ne B3E3F5 0.58
Na AB5CF2 1.66|Mg 8AFF00 1.41|Al BFA6A6 1.21|Si F0C8A0 1.11|P FF8000 1.07|S FFFF30 1.05|Cl 1FF01F 1.02|Ar 80D1E3 1.06
K 8F40D4 2.03|Ca 3DFF00 1.76|Sc E6E6E6 1.70|Ti BFC2C7 1.60|V A6A6AB 1.53|Cr 8A99C7 1.39|Mn 9C7AC7 1.39|Fe E06633 1.32|Co F090A0 1.26|Ni 50D050 1.24
Cu C88033 1.32|Zn 7D80B0 1.22|Ga C28F8F 1.22|Ge 668F8F 1.20|As BD80E3 1.19|Se FFA100 1.20|Br A62929 1.20|Kr 5CB8D1 1.16
Rb 702EB0 2.20|Sr 00FF00 1.95|Y 94FFFF 1.90|Zr 94E0E0 1.75|Nb 73C2C9 1.64|Mo 54B5B5 1.54|Tc 3B9E9E 1.47|Ru 248F8F 1.46|Rh 0A7D8C 1.42|Pd 006985 1.39
Ag C0C0C0 1.45|Cd FFD98F 1.44|In A67573 1.42|Sn 668080 1.39|Sb 9E63B5 1.39|Te D47A00 1.38|I 940094 1.39|Xe 429EB0 1.40
Cs 57178F 2.44|Ba 00C900 2.15|La 70D4FF 2.07|Ce FFFFC7 2.04|Pr D9FFC7 2.03|Nd C7FFC7 2.01|Pm A3FFC7 1.99|Sm 8FFFC7 1.98|Eu 61FFC7 1.98|Gd 45FFC7 1.96
Tb 30FFC7 1.94|Dy 1FFFC7 1.92|Ho 00FF9C 1.92|Er 00E675 1.89|Tm 00D452 1.90|Yb 00BF38 1.87|Lu 00AB24 1.87
Hf 4DC2FF 1.75|Ta 4DA6FF 1.70|W 2194D6 1.62|Re 267DAB 1.51|Os 266696 1.44|Ir 175487 1.41|Pt D0D0E0 1.36|Au FFD123 1.36|Hg B8B8D0 1.32
Tl A6544D 1.45|Pb 575961 1.46|Bi 9E4FB5 1.48|Po AB5C00 1.40|At 754F45 1.50|Rn 428296 1.50
Fr 420066 2.60|Ra 007D00 2.21|Ac 70ABFA 2.15|Th 00BAFF 2.06|Pa 00A1FF 2.00|U 008FFF 1.96|Np 0080FF 1.90|Pu 006BFF 1.87|Am 545CF2 1.80|Cm 785CE3 1.69
`;

export const ELEMENTS = {};
for (const item of RAW.replace(/\n/g, '|').split('|')) {
  const t = item.trim().split(/\s+/);
  if (t.length < 3) continue;
  ELEMENTS[t[0]] = { symbol: t[0], color: '#' + t[1], rcov: parseFloat(t[2]) };
}
ELEMENTS.X = { symbol: 'X', color: '#ff00ff', rcov: 0.8 };   // unknown / dummy
ELEMENTS.D = { ...ELEMENTS.H, symbol: 'D' };

export const SYMBOLS = Object.keys(ELEMENTS).filter(s => s !== 'X');

const BY_Z = SYMBOLS.filter(s => s !== 'D');
const Z_ORDER = ['H','He','Li','Be','B','C','N','O','F','Ne','Na','Mg','Al','Si','P','S','Cl','Ar','K','Ca','Sc','Ti','V','Cr','Mn','Fe','Co','Ni','Cu','Zn','Ga','Ge','As','Se','Br','Kr','Rb','Sr','Y','Zr','Nb','Mo','Tc','Ru','Rh','Pd','Ag','Cd','In','Sn','Sb','Te','I','Xe','Cs','Ba','La','Ce','Pr','Nd','Pm','Sm','Eu','Gd','Tb','Dy','Ho','Er','Tm','Yb','Lu','Hf','Ta','W','Re','Os','Ir','Pt','Au','Hg','Tl','Pb','Bi','Po','At','Rn','Fr','Ra','Ac','Th','Pa','U','Np','Pu','Am','Cm'];
export const ATOMIC_NUMBER = {};
Z_ORDER.forEach((s, i) => { ATOMIC_NUMBER[s] = i + 1; });
void BY_Z;

export function symbolFromZ(z) { return Z_ORDER[z - 1] || 'X'; }

/** Normalise "O1", "Hf4+", "o2-", "HF" → "O", "Hf", "O", "Hf" */
export function cleanSymbol(s) {
  const m = /^([A-Za-z]{1,2})/.exec(String(s).trim());
  if (!m) return 'X';
  let sym = m[1][0].toUpperCase() + (m[1][1] || '').toLowerCase();
  if (!ELEMENTS[sym] && sym.length === 2) sym = sym[0];       // "Oa" → "O"
  return ELEMENTS[sym] ? sym : 'X';
}

export function elementInfo(sym) { return ELEMENTS[sym] || ELEMENTS.X; }
