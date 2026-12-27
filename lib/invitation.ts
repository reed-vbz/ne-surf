// Keep long signed invitations case-sensitive. Only short codes ignore
// capitalization and allow a separator between the two groups.
export function shortCode(value: string) {
  if (!/^[a-hj-np-z2-9]{5}[- ]?[a-hj-np-z2-9]{5}$/i.test(value)) return null;
  return value.replace(/[- ]/, "").toUpperCase();
}

export function invitationCode(value: string) {
  const token = value.trim().replace(/^(?:https:\/\/ne-surf\.vercel\.app\/)?#join=/, "");
  return /^(?:[0-9]|10)\.[\w-]{43}$/.test(token) ? token : shortCode(token);
}
