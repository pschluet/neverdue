export interface Credentials {
  username: string;
  pin: string;
}

export interface Loan {
  checkoutId: string;
  title: string;
  author: string;
  format: string;
  dueDate: string; // YYYY-MM-DD
  status: string;
  timesRenewed: number;
  renewable: boolean;
  fines: number;
}

export interface FeeItem {
  id: string;
  title: string;
  description: string;
  amount: number;
  status: string;
}

export interface Fees {
  total: number;
  items: FeeItem[];
}

export interface RenewResult {
  checkoutId: string;
  ok: boolean;
  dueDate?: string;
  timesRenewed?: number;
  message?: string;
}

export interface LibrarySession {
  getCheckouts(): Promise<Loan[]>;
  getFees(): Promise<Fees>;
  renew(checkoutIds: string[]): Promise<RenewResult[]>;
}

export interface LibraryClient {
  /** Signs in to the given library (its BiblioCommons subdomain); throws LoginError on bad credentials. */
  login(creds: Credentials, libraryId: string): Promise<LibrarySession>;
}

/** A BiblioCommons library: `id` is both its web subdomain and its gateway id. */
export interface Library {
  id: string;
  name: string;
}

export interface LibraryCatalog {
  libraries: Library[];
  fetchedAt: string;
}

export class LoginError extends Error {
  constructor(
    message: string,
    readonly kind: 'bad-credentials' | 'unavailable',
  ) {
    super(message);
    this.name = 'LoginError';
  }
}

export interface LibraryAccount {
  id: string;
  displayName: string;
  maskedCard: string;
  libraryAccountId?: number;
  lastRefreshedAt?: string;
  /** When the scraper last tried this card, whether it succeeded or not. */
  lastAttemptAt?: string;
  lastError?: string;
  /** Set after a bad-credentials sign-in; the scraper skips the account until the PIN is updated. */
  needsAttention?: boolean;
  fees: Fees;
}

export interface Prefs {
  triggers: { overdue: boolean; daysBefore: number | null; onDueDate: boolean; fees: boolean };
  frequency: 'daily' | 'weekly';
  weekday: number; // 0 = Sunday
  hour: number; // 0-23 in timeZone
  timeZone: string;
}

export const DEFAULT_PREFS: Prefs = {
  triggers: { overdue: true, daysBefore: null, onDueDate: false, fees: false },
  frequency: 'daily',
  weekday: 1,
  hour: 8,
  timeZone: 'America/Chicago',
};

export interface PushSub {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
