/**
 * The cart behind the order composer, shared by the waiter screens and the guest app.
 * Prices here are what the person sees; the server prices every line again and refuses
 * the round if a price moved (`quotedUnitPrice`, API.md §2).
 */
import { Decimal, money } from '@cl/shared';

export interface MenuOption {
  id: string;
  name: string;
  priceDelta: string;
  available: boolean;
}

export interface MenuGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: MenuOption[];
}

export interface MenuVariant {
  id: string;
  name: string;
  price: string;
  promotionPrice: string | null;
  available: boolean;
  unavailableReason: string | null;
  isDefault: boolean;
}

export interface MenuItem {
  id: string;
  name: string;
  description: string | null;
  /** Relative to the API base (`menu-photos/…`); null without a photo. */
  imageUrl?: string | null;
  dietaryTags: string[];
  /** The short code typed at the counter, if the item has one. */
  code?: string | null;
  variants: MenuVariant[];
  modifierGroups: MenuGroup[];
}

export interface MenuCategory {
  id: string;
  name: string;
  items: MenuItem[];
}

export interface CartLine {
  key: string;
  variantId: string;
  itemName: string;
  variantName: string;
  optionIds: string[];
  optionNames: string[];
  notes: string;
  qty: number;
  /** Size price (after any promotion) + choices, as shown: "530.00". */
  unitPrice: string;
}

/** What one unit costs with these choices. */
export function unitPrice(
  variant: MenuVariant,
  groups: readonly MenuGroup[],
  optionIds: readonly string[],
): string {
  const options = groups.flatMap((g) => g.options);
  const extras = optionIds.reduce(
    (sum, id) => sum.plus(options.find((o) => o.id === id)?.priceDelta ?? '0'),
    new Decimal(0),
  );
  return money.format(new Decimal(variant.promotionPrice ?? variant.price).plus(extras));
}

/** Problems with a choice of options for an item, in words; empty when it can be added. */
export function choiceProblems(
  groups: readonly MenuGroup[],
  optionIds: readonly string[],
): string[] {
  return groups.flatMap((g) => {
    const n = optionIds.filter((id) => g.options.some((o) => o.id === id)).length;
    if (n < g.minSelect) return [`${g.name}: choose at least ${String(g.minSelect)}`];
    if (n > g.maxSelect) return [`${g.name}: choose at most ${String(g.maxSelect)}`];
    return [];
  });
}

export function cartTotal(lines: readonly CartLine[]): string {
  return money.format(
    lines.reduce((sum, l) => sum.plus(new Decimal(l.unitPrice).times(l.qty)), new Decimal(0)),
  );
}

/** "450.00" → "Rs 450"; paisa only when there are some. */
export function rupees(amount: string): string {
  const [whole = amount, paisa = '00'] = amount.split('.');
  return paisa === '00' ? `Rs ${whole}` : `Rs ${whole}.${paisa}`;
}

/** The body of a round submission (API.md §5.1 / §5.4). */
export function roundBody(lines: readonly CartLine[]) {
  return {
    lines: lines.map((l) => ({
      variantId: l.variantId,
      qty: l.qty,
      modifierOptionIds: l.optionIds,
      ...(l.notes.trim() ? { notes: l.notes.trim() } : {}),
      quotedUnitPrice: l.unitPrice,
    })),
  };
}

/** Pieces of one item in one order: the server refuses more (orders/schema.ts). */
export const GUEST_QTY = 20;
export const STAFF_QTY = 999;

/**
 * Adds a line to the cart. The same size with the same choices and no note raises that line's
 * quantity instead of adding a second line (owner's request, Dec 2026).
 */
export function addToCart(cart: readonly CartLine[], line: CartLine, most = STAFF_QTY): CartLine[] {
  const same = (c: CartLine) =>
    c.variantId === line.variantId &&
    !c.notes.trim() &&
    !line.notes.trim() &&
    [...c.optionIds].sort().join() === [...line.optionIds].sort().join();
  const i = cart.findIndex(same);
  if (i < 0) return [...cart, line];
  return cart.map((c, j) => (j === i ? { ...c, qty: Math.min(most, c.qty + line.qty) } : c));
}
