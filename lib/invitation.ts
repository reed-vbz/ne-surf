// Accept the original private URL as well as the part after #join=.
// The server still verifies the signature and checks for a previous claim.
export function invitationCode(value: string) {
  return (
    value.trim().match(/^(?:https:\/\/ne-surf\.vercel\.app\/#join=|#join=)?((?:[0-9]|10)\.[\w-]{43})$/)?.[1] ??
    null
  );
}
