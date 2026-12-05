export interface Fees {
  total: number;
  items: { id: string; title: string; description: string; amount: number; status: string }[];
}
export interface Account {
  id: string;
  displayName: string;
  maskedCard: string;
  lastRefreshedAt?: string;
  /** When the server last tried this card, whether it succeeded or not. */
  lastAttemptAt?: string;
  lastError?: string;
  needsAttention?: boolean;
  fees: Fees;
}
export interface Loan {
  accountId: string;
  checkoutId: string;
  title: string;
  author: string;
  format: string;
  dueDate: string;
  status: string;
  timesRenewed: number;
  renewable: boolean;
  fines: number;
}
export interface LoansResponse {
  accounts: Account[];
  loans: Loan[];
  lastManualRefreshAt?: string;
}
export interface RenewResult {
  checkoutId: string;
  ok: boolean;
  dueDate?: string;
  timesRenewed?: number;
  message?: string;
}
export interface Library {
  id: string;
  name: string;
}
export interface LibraryState {
  /** Null until the user picks one; cards can't be added before then. */
  selected: Library | null;
  libraries: Library[];
  /** The choice can't change while any cards exist. */
  locked: boolean;
}
/** alive: the library answered; dead: it's gone and was removed; unknown: couldn't tell. */
export type LibraryCheck = 'alive' | 'dead' | 'unknown';
export interface Prefs {
  triggers: { overdue: boolean; daysBefore: number | null; onDueDate: boolean; fees: boolean };
  frequency: 'daily' | 'weekly';
  weekday: number;
  hour: number;
  timeZone: string;
}
export interface PushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface Me {
  email: string;
  isAdmin: boolean;
}
export interface PersonName {
  givenName?: string;
  familyName?: string;
}
export interface AdminUser extends PersonName {
  sub: string;
  email: string;
  /** Cognito status; FORCE_CHANGE_PASSWORD means invited but never signed in. */
  status: string;
  enabled: boolean;
  createdAt?: string;
  cardCount: number;
  isSelf: boolean;
  /** Shares cards and checkouts with this user; alert settings stay separate. */
  linkedWith?: ({ sub: string; email: string } & PersonName) | null;
}

export interface Api {
  getMe(): Promise<Me>;
  adminListUsers(): Promise<AdminUser[]>;
  adminInviteUser(input: { email: string; givenName: string; familyName: string }): Promise<void>;
  adminSetUserName(sub: string, givenName: string, familyName: string): Promise<void>;
  adminSetUserEnabled(sub: string, enabled: boolean): Promise<void>;
  adminDeleteUser(sub: string): Promise<void>;
  adminLinkUsers(sub: string, partner: string): Promise<void>;
  /** `keeper` (one of the two) keeps all the shared cards. */
  adminUnlinkUser(sub: string, keeper: string): Promise<void>;
  getLibrary(): Promise<LibraryState>;
  setLibrary(id: string): Promise<void>;
  /** Admin: probes one library; a dead one is removed from the list for everyone. */
  adminCheckLibrary(id: string): Promise<{ status: LibraryCheck }>;
  getLoans(): Promise<LoansResponse>;
  addAccount(input: { displayName: string; username: string; pin: string }): Promise<Account>;
  updateAccount(id: string, patch: { displayName?: string; pin?: string }): Promise<Account>;
  deleteAccount(id: string): Promise<void>;
  renew(accountId: string, checkoutIds: string[]): Promise<RenewResult[]>;
  /** Starts a background refresh of every card; resolves with when it started. */
  refresh(): Promise<{ startedAt: string }>;
  getPrefs(): Promise<{ prefs: Prefs | null; defaults: Prefs }>;
  putPrefs(prefs: Prefs): Promise<void>;
  addPushSubscription(sub: PushSubscriptionJson): Promise<void>;
  removePushSubscription(endpoint: string): Promise<void>;
}

export interface Auth {
  /** Returns the signed-in email, or null. */
  currentUser(): Promise<string | null>;
  requestCode(email: string): Promise<void>;
  confirmCode(code: string): Promise<void>;
  signOut(): Promise<void>;
}

export interface PushService {
  /** Whether push can work here, and if not, why. */
  status(): 'ready' | 'needs-install' | 'unsupported';
  isSubscribed(): Promise<boolean>;
  subscribe(): Promise<PushSubscriptionJson>;
  unsubscribe(): Promise<string | null>;
}

export interface Services {
  auth: Auth;
  api: Api;
  push: PushService;
}
