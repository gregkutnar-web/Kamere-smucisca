import { normalizeSearch } from "./format.ts";

/** Zaprta smučišča: samo obvestilo pri iskanju. Brez kamer, niso na seznamih, zemljevidu ali v Top 10. */
export type ClosedResort = {
  id: string;
  name: string;
  aliases: string[];
  closedSince: string;
  closedLabel: string;
  note: string;
  source: string;
};

export const closedResorts: ClosedResort[] = [
  {
    "id": "kanin",
    "name": "Kanin",
    "aliases": [
      "kanin",
      "kanina",
      "kaninu",
      "kanine",
      "bovec",
      "bovško",
      "canin",
      "kanin bovec"
    ],
    "closedSince": "jesen 2023",
    "closedLabel": "zaprto od jeseni 2023",
    "note": "Ponovno odprtje še ni znano.",
    "source": "https://portal24.si/kanin-zaprt-ze-cetrto-zimo-dogovor-o-obnovi-in-drzavna-pomoc-se-nista-dokoncna/"
  },
  {
    "id": "zelenica",
    "name": "Zelenica",
    "aliases": [
      "zelenica",
      "zelenice",
      "zelenici",
      "zelenico",
      "ljubelj"
    ],
    "closedSince": "2012",
    "closedLabel": "zaprto od leta 2012",
    "note": "Ponovno odprtje še ni znano.",
    "source": "https://www.zelenica.info/"
  },
  {
    "id": "velika-planina",
    "name": "Velika planina",
    "aliases": [
      "velika planina",
      "velike planine",
      "veliki planini",
      "veliko planino",
      "veliko planina",
      "zeleni rob",
      "šimnovec",
      "velikaplanina"
    ],
    "closedSince": "sezona 2026/27",
    "closedLabel": "ne obratuje v sezoni 2026/27",
    "note": "Ponovno odprtje še ni znano.",
    "source": "https://www.velikaplanina.si/"
  }
];

function clean(value: string): string {
  return normalizeSearch(value).replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}

export function closedResortNotice(resort: ClosedResort): string {
  if (resort.closedLabel.startsWith("ne obratuje")) return resort.name + " – smučišče " + resort.closedLabel;
  return resort.name + " – smučišče ne obratuje (" + resort.closedLabel + ")";
}

export function findClosedResorts(query: string): ClosedResort[] {
  const q = clean(query).replace(/^(smucisce|smucisca|ski)\s+/, "").trim();
  if (q.length < 2) return [];
  return closedResorts.filter((r) =>
    [r.name, ...r.aliases].some((alias) => {
      const a = clean(alias);
      const words = a.split(" ");
      return words.some((_, i) => words.slice(i).join(" ").startsWith(q));
    }),
  );
}

export function closedResortById(id: string): ClosedResort | undefined {
  return closedResorts.find((r) => r.id === id);
}
