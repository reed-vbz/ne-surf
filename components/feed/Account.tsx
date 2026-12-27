"use client";
import { useEffect, useState, type FormEvent } from "react";
import { invitationCode } from "@/lib/invitation";
import { platform } from "@/lib/platform";
import { resolveInvitation } from "@/lib/platform/crew";
import { useRouter } from "next/navigation";
import { authenticate, guestStars, refreshAccount, retrySave, useAccount } from "@/lib/stars";

export default function Account({
  create,
  invite: incoming,
  clearInvite,
  showLogin,
  inProfile = false,
}: {
  create: boolean;
  invite: string;
  clearInvite: () => void;
  showLogin: boolean;
  inProfile?: boolean;
}) {
  const router = useRouter();
  const { user, status, error } = useAccount();
  const [entered, setInvite] = useState("");
  const invite = entered || incoming;
  const [joining, setJoining] = useState(create && !incoming);
  const [signIn, setSignIn] = useState(showLogin);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [checked, setChecked] = useState<{ entered: string; signed: string } | null>(null);
  const available = checked?.entered === invite ? checked.signed : "";
  const [importStars, setImportStars] = useState(false);
  const registering = !!invite && !signIn;
  useEffect(() => {
    if (!registering || user || joining) return;
    let live = true;
    resolveInvitation(invite)
      .then(async (signed) => {
        if (!live) return;
        await platform.checkInvite(signed);
        if (live) setChecked({ entered: invite, signed });
      })
      .catch((e) => {
        if (live)
          setFailure(
            e.name === "Error" ? e.message : "Unable to check this invitation. Reopen the link to try again.",
          );
      });
    return () => {
      live = false;
    };
  }, [invite, registering, user, joining]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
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
      if (registering && !available) return;
      await authenticate(
        registering
          ? { action: "register", name, password, invite: available, stars: importStars ? guestStars() : [] }
          : { action: "login", name, password },
      );
      setInvite("");
      setChecked(null);
      clearInvite();
      setSignIn(false);
      if (registering && !inProfile) router.push("/crew");
    } catch (e) {
      setFailure(e instanceof Error && e.name === "Error" ? e.message : "Couldn’t connect. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="ne-members" aria-label="Nor’easter account">
      {user ? (
        <form onSubmit={submit}>
          <div className="ne-line">
            <strong>@{user.name}</strong>
            {!inProfile && (
              <button type="button" className="link" disabled={busy || status === "saving"} onClick={() => router.push("/crew")}>
                Edit profile
              </button>
            )}
            <button type="submit" className="link" disabled={busy || status === "saving"} aria-busy={busy}>
              {busy ? "Signing out…" : "Sign out"}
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
      ) : joining ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const link = String(new FormData(event.currentTarget).get("link")).trim();
            const code = invitationCode(link);
            if (!code) {
              setFailure("Enter your invitation code or paste the full link.");
              return;
            }
            setFailure("");
            setInvite(code);
            setChecked(null);
            setJoining(false);
            setSignIn(false);
          }}
        >
          <h3>Create profile</h3>
          <p>Enter your code or paste your invitation link to create a profile.</p>
          <label>
            Invitation code or link
            <input
              type="text"
              name="link"
              required
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              placeholder="Enter code or paste link"
            />
          </label>
          <button type="submit" className="ne-submit">
            Continue
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              setJoining(false);
              setSignIn(true);
              setFailure("");
            }}
          >
            Already registered? Sign in
          </button>
        </form>
      ) : signIn || registering ? (
        <form onSubmit={submit} key={registering ? "register" : "login"}>
          <h3>{registering ? "Create your profile" : "Sign in to Nor’easter"}</h3>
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
                  <input
                    type="checkbox"
                    checked={importStars}
                    onChange={(e) => setImportStars(e.target.checked)}
                  />
                  Copy saved places from this browser
                </label>
              )}
              <button className="ne-submit" disabled={busy} aria-busy={busy} type="submit">
                {busy ? (registering ? "Creating profile…" : "Signing in…") : registering ? "Create profile" : "Sign in"}
              </button>
            </>
          )}
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => {
              setFailure("");
              if (!registering && inProfile) { router.push("/"); return; }
              setSignIn(registering);
              setChecked(null);
              setInvite("");
              clearInvite();
            }}
          >
            {registering ? "Already registered? Sign in" : inProfile ? "Back to feed" : "Continue as guest"}
          </button>
          {(!registering || (failure && !available)) && (
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => {
                setJoining(true);
                setFailure("");
              }}
            >
              {registering ? "Try another invitation" : "Create profile"}
            </button>
          )}
        </form>
      ) : (
        <div className="ne-line">
          <button className="ne-submit" onClick={() => setJoining(true)}>
            Create profile
          </button>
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
