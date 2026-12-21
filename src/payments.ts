import type { Cents } from './money.js';

/**
 * Processor-neutral payment terminal interface.
 *
 * The register only ever talks to a terminal through this interface. The first real
 * implementation will be TSYS Genius (the store's processor, confirmed 2026-11-29) once
 * TSYS provides developer docs. Until then the register uses a mock terminal.
 *
 * CARD DATA NEVER PASSES THROUGH THIS INTERFACE. The terminal reads the card. We only
 * receive the outcome, the processor's reference, and display-safe details (brand,
 * last 4 digits). Never add fields for full card numbers, track data, or CVV.
 */

export type TerminalOutcome =
  /** Money moved. */
  | 'approved'
  /** The card was declined. No money moved. */
  | 'declined'
  /** Cancelled on the terminal or by the register. No money moved. */
  | 'cancelled'
  /** A known failure before anything was sent to the processor. No money moved. */
  | 'error'
  /**
   * We don't know whether money moved (e.g. a timeout after the request was sent).
   * The register MUST resolve this with `lookup()` before retrying, or it could charge twice.
   */
  | 'unknown';

export interface TerminalResult {
  outcome: TerminalOutcome;
  /** The terminal request this answers (our idempotency key). */
  requestId: string;
  /** Amount actually approved. Can be less than requested if partial approval is enabled. */
  approvedCents: Cents;
  /** The processor's transaction reference. Store it on the tender: refunds need it. */
  processorRef?: string;
  authCode?: string;
  cardBrand?: string;
  /** Last 4 digits only. */
  last4?: string;
  entryMode?: 'chip' | 'contactless' | 'swipe' | 'keyed' | 'other';
  /** Short human-readable message for the cashier. */
  message: string;
}

export interface TerminalSaleRequest {
  /** Unique per attempt. Lets the provider (and `lookup`) detect retries. */
  requestId: string;
  saleId: string;
  amountCents: Cents;
}

export interface TerminalRefundRequest {
  requestId: string;
  /** The return transaction this refund belongs to. */
  saleId: string;
  amountCents: Cents;
  /**
   * The original card tender. Refund by reference is the fix for Erply pain point #2.
   * Whether TSYS Genius allows refunds WITHOUT a reference is UNKNOWN.
   */
  original?: { providerId: string; processorRef: string };
}

export interface TerminalCapabilities {
  refundByReference: boolean;
  refundWithoutReference: boolean;
  partialApproval: boolean;
  /** Can a sale be voided (same day, before settlement) instead of refunded? */
  voidByReference: boolean;
}

export interface TerminalStatus {
  reachable: boolean;
  /** e.g. 'idle', 'busy'. Provider-specific; for display only. */
  state: string;
  message?: string;
}

export interface PaymentTerminal {
  /** e.g. 'mock', 'tsys-genius'. Stored on every card tender. */
  readonly providerId: string;
  readonly capabilities: TerminalCapabilities;
  status(signal?: AbortSignal): Promise<TerminalStatus>;
  sale(req: TerminalSaleRequest, signal?: AbortSignal): Promise<TerminalResult>;
  refund(req: TerminalRefundRequest, signal?: AbortSignal): Promise<TerminalResult>;
  /** Asks the terminal to abandon the current request (customer walked away, etc.). */
  cancel(): Promise<void>;
  /** Finds the final outcome of a request whose result was 'unknown'. */
  lookup(requestId: string, signal?: AbortSignal): Promise<TerminalResult | null>;
}

/** The register's practice card terminal (MockTerminal): provider "mock", references "MOCK-…". */
export const PRACTICE_CARD_PROVIDER = 'mock';

/**
 * A card payment or refund made on the practice card terminal, which approves every amount and moves no
 * money (R-1). The receipt says so under it (QC Q184), and the server refuses a store's sale with one
 * unless the store allows them (staging and rehearsals only).
 */
export function isPracticeCard(t: { type: string; providerId?: string | null; processorRef?: string | null }): boolean {
  return t.type === 'card' && (t.providerId === PRACTICE_CARD_PROVIDER || (t.processorRef ?? '').toUpperCase().startsWith('MOCK-'));
}

/** True when money definitely did not move, so it's safe to try again or pick another tender. */
export function isSafeToRetry(result: TerminalResult): boolean {
  return result.outcome === 'declined' || result.outcome === 'cancelled' || result.outcome === 'error';
}
