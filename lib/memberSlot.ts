// Existing invite slots stay valid and cannot be minted by open signup.
// A private slot is deterministic so a retry can finish an interrupted
// username reservation without ever replacing another member's record.
export const sessionFormat = /^([0-9]|10|p[0-9a-f]{32})\.[A-Za-z0-9_-]{43}$/;
export const slotMessage = (name: string) => "personal-slot:v1:" + name.toLowerCase();

// An account-change guard, never an access credential. A new session for the
// same account can recover its own drafts. A recycled slot has a new salt.
export const bindingMessage = (slot: string, salt: string) => "account-view:v1:" + slot + ":" + salt;
