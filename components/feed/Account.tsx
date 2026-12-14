"use client";
import { useEffect, useState, type FormEvent } from "react";
import { accountRequest, authenticate, guestStars, refreshAccount, retrySave, useAccount } from "@/lib/stars";

export default function Account({
  invite,
  clearInvite,
  showLogin,
}: {
  invite: string;
  clearInvite: () => void;
  showLogin: boolean;
}) {
  const { user, status, error } = useAccount();
  const [signIn, setSignIn] = useState(showLogin);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [available, setAvailable] = useState(false);
  const [importStars, setImportStars] = useState(false);
  const registering = !!invite && !signIn;
  useEffect(() => {
    if (!registering || user) return;
    let live = true;
    accountRequest({ action: "check", invite })
      .then(() => {
        if (live) setAvailable(true);
      })
      .catch((e) => {
        if (live)
          setFailure(e.name === "Error" ? e.message : "Unable to check this invitation. Reopen the link to try again.");
      });
    return () => {
      live = false;
    };
  }, [invite, registering, user]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("username")).trim(),
      password = String(form.get("password"));
    if (registering && password !== form.get("confirm")) {
      setFailure("Passwords don’t match.");
      return;
    }
    setBusy(true);
    setFailure("");
    try {
      if (user) {
        await authenticate({ action: "logout" });
        window.location.replace("/");
        return;
      }
      await authenticate(
        registering
          ? { action: "register", name, password, invite, stars: importStars ? guestStars() : [] }
          : { action: "login", name, password },
      );
      clearInvite();
      setSignIn(false);
    } catch (e) {
      setFailure(e instanceof Error && e.name === "Error" ? e.message : "Couldn’t connect. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="ne-members" aria-label="Nor’east account">
      {user ? (
        <form onSubmit={submit}>
          <div className="ne-line">
            <strong>@{user.name}</strong>
            <button type="submit" className="link" disabled={busy || status === "saving"}>
              Sign out
            </button>
          </div>
          <small role="status">
            {status === "saving"
              ? "Saving changes…"
              : status === "error"
                ? "Sync interrupted"
                : "Saved to your account"}
          </small>
          {invite && <p>Sign out before opening an invitation for another person.</p>}
        </form>
      ) : status === "checking" ? (
        <small>Checking sign-in…</small>
      ) : signIn || registering ? (
        <form onSubmit={submit} key={registering ? "register" : "login"}>
          <h3>{registering ? "Create your account" : "Sign in to Nor’east"}</h3>
          <p>
            {registering
              ? "Choose a username and save your password in your password manager. This invitation works once. There’s no email reset."
              : "Use the same login on your phone and computer. New here? Open your personal invitation to create an account."}
          </p>
          {registering && !available && !failure && <small>Checking invitation…</small>}
          {(!registering || available) && (
            <>
              <label>
                Username
                <input
                  name="username"
                  required
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  pattern="[a-zA-Z0-9_\-]{3,30}"
                  title="3–30 letters, digits, underscores or hyphens"
                  minLength={3}
                  maxLength={30}
                  placeholder="e.g. northshore"
                />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  required
                  autoComplete={registering ? "new-password" : "current-password"}
                  maxLength={128}
                  minLength={registering ? 15 : 1}
                  placeholder={registering ? "At least 15 characters" : "Password"}
                />
              </label>
              {registering && (
                <label>
                  Confirm password
                  <input name="confirm" type="password" required autoComplete="new-password" maxLength={128} />
                </label>
              )}
              {registering && guestStars().length > 0 && (
                <label className="ne-import">
                  <input type="checkbox" checked={importStars} onChange={(e) => setImportStars(e.target.checked)} />
                  Copy saved places from this browser
                </label>
              )}
              <button className="ne-submit" disabled={busy} type="submit">
                {busy ? "Please wait…" : registering ? "Create account" : "Sign in"}
              </button>
            </>
          )}
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => {
              setFailure("");
              setSignIn(registering);
              clearInvite();
            }}
          >
            {registering ? "Already registered? Sign in" : "Continue as guest"}
          </button>
        </form>
      ) : (
        <div className="ne-line">
          <strong>Sync across devices</strong>
          <button className="link" onClick={() => setSignIn(true)}>
            Sign in
          </button>
        </div>
      )}
      {failure && <p role="alert">{failure}</p>}
      {error && (
        <div role="alert">
          {error}
          <div className="ne-line">
            <button className="link" onClick={retrySave}>
              Retry
            </button>
            {user && (
              <button className="link" onClick={() => void refreshAccount(true)}>
                Load server copy
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
