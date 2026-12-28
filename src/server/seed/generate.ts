import { toCsvField } from "../domain/csv.ts";
import { addDays, monthEnd, monthsInRange } from "../domain/dates.ts";
import { DEMO_END_DATE, DEMO_START_MONTH } from "./reference-data.ts";

/** A synthetic statement row. Amounts are integer cents; negative = money out. */
export interface SynthRow {
  date: string;
  description: string;
  cents: number;
  category: string;
  reference?: string;
}

/** mulberry32: small, fast, deterministic. Same seed → same demo data. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function centsToDecimal(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function rowsToCsv(rows: readonly SynthRow[], withReference: boolean): string {
  const header = withReference
    ? "date,description,amount,category,reference"
    : "date,description,amount,category";
  const lines = rows.map((r) => {
    // The amount is generated from integer cents. Only textual cells need escaping.
    const base = [
      toCsvField(r.date),
      toCsvField(r.description),
      centsToDecimal(r.cents),
      toCsvField(r.category),
    ];
    if (withReference) base.push(toCsvField(r.reference ?? ""));
    return base.join(",");
  });
  return `${[header, ...lines].join("\n")}\n`;
}

export interface Statements {
  /** account slug → month (YYYY-MM) → rows */
  byAccount: Record<string, Map<string, SynthRow[]>>;
}

const day = (month: string, d: number): string => {
  const end = Number(monthEnd(month).slice(8));
  return `${month}-${String(Math.min(d, end)).padStart(2, "0")}`;
};

export function generateStatements(seed = 20261215): Statements {
  const rnd = prng(seed);
  const int = (lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => {
    const v = xs[Math.floor(rnd() * xs.length)];
    if (v === undefined) throw new Error("pick from empty list");
    return v;
  };
  let refSeq = 100000;
  const ref = (prefix: string): string => {
    refSeq += int(1, 97);
    return `${prefix}-${refSeq}`;
  };

  const months = monthsInRange(DEMO_START_MONTH, DEMO_END_DATE.slice(0, 7));
  const checking = new Map<string, SynthRow[]>();
  const card = new Map<string, SynthRow[]>();
  const opChecking = new Map<string, SynthRow[]>();
  const workshopCard = new Map<string, SynthRow[]>();
  const wallet = new Map<string, SynthRow[]>();

  for (const m of months) {
    const pc: SynthRow[] = [];
    const rc: SynthRow[] = [];
    const bc: SynthRow[] = [];
    const sc: SynthRow[] = [];
    const bw: SynthRow[] = [];
    const walletTopUp = int(15000, 30000);
    const cardPayment = int(180000, 320000);
    const workshopPayment = int(90000, 160000);
    const draw = 520000;

    // Reedsluice Checking (personal checking)
    pc.push({
      date: day(m, 1),
      description: "RENT - BELFRYMOOR FLATS",
      cents: -185000,
      category: "Rent",
    });
    pc.push({
      date: day(m, 2),
      description: "TRANSFER FROM WORKSHOP OPERATING",
      cents: draw,
      category: "Owner Draw",
    });
    pc.push({
      date: day(m, 15),
      description: "SPOOLWIRE FIBER",
      cents: -6500,
      category: "Utilities",
    });
    pc.push({
      date: day(m, 18),
      description: "MUNICIPAL POWER & WATER",
      cents: -int(7000, 14000),
      category: "Utilities",
    });
    pc.push({
      date: day(m, 20),
      description: "VELLUMFIELD CARD AUTOPAY",
      cents: -cardPayment,
      category: "Credit Card Payment",
    });
    pc.push({
      date: day(m, 28),
      description: "INTEREST PAYMENT",
      cents: int(100, 400),
      category: "Interest",
    });
    // Moving money to Pebbleknot Wallet is a transfer between your own accounts: it
    // appears on both sides and must count as spending on neither.
    pc.push({
      date: day(m, 9),
      description: "PEBBLEKNOT WALLET TRANSFER",
      cents: -walletTopUp,
      category: "Transfer",
    });
    bw.push({
      date: day(m, 9),
      description: "TRANSFER FROM REEDSLUICE",
      cents: walletTopUp,
      category: "Transfer",
      reference: ref("PW"),
    });
    for (let i = int(2, 4); i > 0; i -= 1) {
      const [description, category] = pick([
        ["WALLET CARD CINDERKETTLE COFFEE #7", "Restaurants"],
        ["WALLET CARD LARDERHOOK MART", "Groceries"],
        ["WALLET CARD LINTWASH & PRESS", "Shopping"],
      ] as const);
      bw.push({
        date: day(m, int(10, 28)),
        description,
        cents: -int(450, 2800),
        category,
        reference: ref("PW"),
      });
    }
    if (rnd() < 0.5) {
      bw.push({
        date: day(m, int(1, 28)),
        description: "WALLET TRANSFER - SHARED DINNER",
        cents: -int(1200, 6500),
        category: "Restaurants",
        reference: ref("PW"),
      });
    }
    if (rnd() < 0.4) {
      pc.push({
        date: day(m, int(5, 25)),
        description: "YARROWKILN APOTHECARY #18",
        cents: -int(900, 4500),
        category: "Health",
      });
    }

    // Vellumfield Card (personal, with some business use)
    for (const d of [3, 10, 17, 24]) {
      rc.push({
        date: day(m, d),
        description: "BORAGEFIELD GROCERS #0412",
        cents: -int(4500, 16000),
        category: "Groceries",
        reference: ref("VC"),
      });
    }
    for (let i = 0; i < 5; i += 1) {
      const place = pick([
        "MARROWTIN BISTRO",
        "TALLOWWOK NOODLE BAR",
        "CINDERKETTLE COFFEE #7",
        "FENNELPOT KITCHEN",
        "PIERLATCH 9 TACOS",
      ]);
      rc.push({
        date: day(m, int(1, 27)),
        description: place,
        cents: -int(600, 8500),
        category: "Restaurants",
        reference: ref("VC"),
      });
    }
    rc.push({
      date: day(m, 8),
      description: "PLINTHPOST FUEL #22",
      cents: -int(3500, 6000),
      category: "Gas",
      reference: ref("VC"),
    });
    rc.push({
      date: day(m, 23),
      description: "PLINTHPOST FUEL #22",
      cents: -int(3500, 6000),
      category: "Gas",
      reference: ref("VC"),
    });
    rc.push({
      date: day(m, 1),
      description: "CIVIC RAIL TRANSIT PASS",
      cents: -2500,
      category: "Transportation",
      reference: ref("VC"),
    });
    for (let i = int(0, 2); i > 0; i -= 1) {
      rc.push({
        date: day(m, int(2, 27)),
        description: "BARROWSTALL GOODS",
        cents: -int(2000, 15000),
        category: "Shopping",
        reference: ref("VC"),
      });
    }
    rc.push({
      date: day(m, 6),
      description: "CRANKREEL*MEMBERSHIP",
      cents: m >= "2026-07" ? -1799 : -1549,
      category: "Entertainment",
      reference: ref("VC"),
    });
    rc.push({
      date: day(m, 12),
      description: "FRETSPOOL MUSIC",
      cents: -1099,
      category: "Entertainment",
      reference: ref("VC"),
    });
    if (m <= "2026-11") {
      rc.push({
        date: day(m, 28),
        description: "PLINTHLIFT FITNESS",
        cents: -3900,
        category: "Health",
        reference: ref("VC"),
      });
    }
    if (m === "2025-11" || m === "2026-11") {
      rc.push({
        date: day(m, 20),
        description: "SHUTTERTIN PHOTOS ANNUAL",
        cents: -9999,
        category: "Software",
        reference: ref("VC"),
      });
    }
    if (m >= "2026-11") {
      rc.push({
        date: day(m, 3),
        description: "NEEDLEWEIR AUDIO",
        cents: -1495,
        category: "Entertainment",
        reference: ref("VC"),
      });
    }
    rc.push({
      date: day(m, 9),
      description: "RULERBENCH UI*PRO",
      cents: -1200,
      category: "Software",
      reference: ref("VC"),
    });
    rc.push({
      date: day(m, 14),
      description: "JOINERBENCH GIT*PERSONAL PRO",
      cents: -700,
      category: "Software",
      reference: ref("VC"),
    });
    rc.push({
      date: day(m, 22),
      description: "PAYMENT RECEIVED - THANK YOU",
      cents: cardPayment,
      category: "Credit Card Payment",
      reference: ref("VC"),
    });
    if (m === "2026-08") {
      rc.push({
        date: day(m, 11),
        description: "GALEWEIR AIRWAYS",
        cents: -42000,
        category: "Travel",
        reference: "VC-TRAVEL-0811",
      });
      rc.push({
        date: day(m, 19),
        description: "BARROWSTALL GOODS RETURN",
        cents: 3499,
        category: "Shopping",
        reference: ref("VC"),
      });
    }

    // Workshop Operating (business checking)
    bc.push({
      date: day(m, 2),
      description: "OWNER DRAW TRANSFER",
      cents: -draw,
      category: "Owner Draw",
    });
    bc.push({
      date: day(m, 5),
      description: "CLIENT PAYMENT - LARCHKILN LABS",
      cents: int(400000, 900000),
      category: "Client Payment",
    });
    bc.push({
      date: day(m, 20),
      description: "CLIENT PAYMENT - BRACKENKILN & CO",
      cents: int(250000, 500000),
      category: "Client Payment",
    });
    bc.push({
      date: day(m, 10),
      description: "BRAMBERWARD INSURANCE",
      cents: -12500,
      category: "Insurance",
    });
    bc.push({
      date: day(m, 21),
      description: "PAYMENT TO WORKSHOP CARD",
      cents: -workshopPayment,
      category: "Credit Card Payment",
    });
    bc.push({
      date: day(m, 25),
      description: "ACCOUNT SERVICE FEE",
      cents: -1500,
      category: "Fees",
    });
    if (m === "2026-03" || m === "2026-09" || m === "2026-11") {
      bc.push({
        date: day(m, 27),
        description: "BURINPRESS DESIGN INVOICE",
        cents: -int(80000, 240000),
        category: "Professional Services",
      });
    }

    // Workshop Card (business)
    sc.push({
      date: day(m, 1),
      description: `KILNRACK COMPUTE*INV-${int(1000, 9999)}`,
      cents: -int(28000, 36000),
      category: "Cloud Services",
      reference: ref("WC"),
    });
    sc.push({
      date: day(m, 3),
      description: "LOUVERHOOK FUNCTIONS",
      cents: -int(4000, 5200),
      category: "Cloud Services",
      reference: ref("WC"),
    });
    sc.push({
      date: day(m, 4),
      description: "PAVERKILN DB",
      cents: m >= "2026-05" ? -11900 : -8900,
      category: "Cloud Services",
      reference: ref("WC"),
    });
    sc.push({
      date: day(m, 7),
      description: "TURNTABLEWEIR EDGE",
      cents: -2000,
      category: "Cloud Services",
      reference: ref("WC"),
    });
    sc.push({
      date: day(m, 9),
      description: "HEDDLEPIN AI*API USAGE",
      cents: -int(11000, 14000),
      category: "Software",
      reference: ref("WC"),
    });
    sc.push({
      date: day(m, 11),
      description: "SCAFFOLDPIN CI",
      cents: m >= "2026-10" ? -5900 : -4900,
      category: "Software",
      reference: ref("WC"),
    });
    if (m >= "2026-10") {
      sc.push({
        date: day(m, 13),
        description: "CLOCHEPANE LOGS",
        cents: -2900,
        category: "Software",
        reference: ref("WC"),
      });
    }
    sc.push({
      date: day(m, 16),
      description: "LETTERCHUTE MAIL",
      cents: -1500,
      category: "Software",
      reference: ref("WC"),
    });
    sc.push({
      date: day(m, 14),
      description: "JOINERBENCH GIT*TEAM",
      cents: -2100,
      category: "Software",
      reference: ref("WC"),
    });
    if (m === "2025-12" || m === "2026-12") {
      sc.push({
        date: day(m, 4),
        description: "CHALKSIGN DNS*RENEWAL",
        cents: m === "2025-12" ? -4500 : -5200,
        category: "Software",
        reference: ref("WC"),
      });
    }
    if (rnd() < 0.5) {
      sc.push({
        date: day(m, int(5, 25)),
        description: "AWLPRESS OFFICE SUPPLY",
        cents: -int(1500, 9000),
        category: "Office Supplies",
        reference: ref("WC"),
      });
    }
    sc.push({
      date: day(m, 23),
      description: "PAYMENT RECEIVED - THANK YOU",
      cents: workshopPayment,
      category: "Credit Card Payment",
      reference: ref("WC"),
    });

    const clip = (rows: SynthRow[]): SynthRow[] =>
      rows
        .filter((r) => r.date <= DEMO_END_DATE)
        .sort((a, b) => a.date.localeCompare(b.date) || a.description.localeCompare(b.description));
    checking.set(m, clip(pc));
    wallet.set(m, clip(bw));
    card.set(m, clip(rc));
    opChecking.set(m, clip(bc));
    workshopCard.set(m, clip(sc));
  }
  return {
    byAccount: {
      "reedsluice-checking": checking,
      "vellumfield-card": card,
      "pebbleknot-wallet": wallet,
      "workshop-checking": opChecking,
      "workshop-card": workshopCard,
    },
  };
}

/**
 * Builds the CSV "export" for one statement month. Checking exports overlap
 * the previous month by three days (like a typical date-range download), which
 * the importer must de-duplicate.
 */
export function statementCsv(
  statements: Statements,
  account: string,
  month: string,
  withReference: boolean,
): string {
  const byMonth = statements.byAccount[account];
  if (!byMonth) throw new Error(`no statements for ${account}`);
  const rows = [...(byMonth.get(month) ?? [])];
  if (!withReference) {
    const overlapFrom = addDays(`${month}-01`, -3);
    for (const [m, prev] of byMonth) {
      if (m < month) rows.unshift(...prev.filter((r) => r.date >= overlapFrom));
    }
    rows.sort((a, b) => a.date.localeCompare(b.date) || a.description.localeCompare(b.description));
  }
  return rowsToCsv(rows, withReference);
}
