"use client";

// /join#w=<wallet>&rp=<rpId>: run on a NEW device. `rp` is the inviting device's rpId (T1: a wallet
// made before T1 keeps "niaraglobal.com"; a link without it is from before T1). Creates a passkey here, stores it as
// this browser's session and shows a /cosign link asking a device already on
// the wallet to approve AddPasskey. Waits until the key appears on-chain.
import Link from "next/link";
import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { acceptedRpIds, rpIdForJoin } from "@/lib/config";
import { configInfo, fetchWallet } from "@/lib/chain";
import { pollDelay } from "@/lib/rpc/poll";
import { hex } from "@/lib/bytes";
import { cosignUrl, type CosignRequest } from "@/lib/cosign";
import { errorText } from "@/lib/error-text";
import { MAX_PASSKEYS, sha256 } from "@/lib/niara";
import { proposeAction } from "@/lib/owner";
import { createPasskey } from "@/lib/passkey";
import { useI18n, useSession } from "./providers";
import { ShareLink } from "./share";
import { Button, Card, Mono, Notice, PageTitle } from "./ui";

function walletFrom(fragment: string): PublicKey | null {
  const w = new URLSearchParams(fragment).get("w");
  if (!w) return null;
  try {
    const k = new PublicKey(w);
    return k.toBase58() === w ? k : null;
  } catch {
    return null;
  }
}

export function JoinScreen({ fragment }: { fragment: string }) {
  const { t } = useI18n();
  const { ready, session, setSession } = useSession();
  const wallet = walletFrom(fragment);
  const [state, setState] = useState<"loading" | "missing" | "full" | "new" | "waiting" | "ready">("loading");
  const [request, setRequest] = useState<CosignRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const walletKey = wallet?.toBase58() ?? "";
  const mine = !!session && !!wallet && session.wallet.equals(wallet);
  const myKey = mine ? hex(session!.passkeyPubkey) : "";

  // Where this device stands, then poll while waiting for approval.
  useEffect(() => {
    if (!walletKey || !ready) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const key = new PublicKey(walletKey);
    const check = async () => {
      const w = await fetchWallet(key);
      if (!live) return;
      if (!w) return setState("missing");
      if (myKey) {
        if (w.passkeys.some((p) => hex(p.pubkey) === myKey)) return setState("ready");
        setState("waiting");
        if (!request && session) {
          const r = await proposeAction(key, { kind: "addPasskey", passkey: { pubkey: session.passkeyPubkey, credentialIdHash: await credHash(session.credentialId) } }, "");
          if (live) setRequest(r);
        }
        timer = setTimeout(() => check().catch(() => {}), pollDelay(4000, document.hidden));
        return;
      }
      setState(w.passkeys.length >= MAX_PASSKEYS ? "full" : "new");
    };
    check().catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [walletKey, ready, myKey, request, session, t]);

  async function create() {
    if (!wallet) return;
    const origin = window.location.origin;
    const accepted = await configInfo()
      .then((c) => acceptedRpIds(origin, c.relyingParties, sha256))
      .catch(() => acceptedRpIds(origin, null, sha256));
    const rpId = rpIdForJoin(new URLSearchParams(fragment).get("rp"), accepted);
    if (!rpId) return setError(t.host.unsupportedTitle);
    setBusy(true);
    setError(null);
    try {
      const pk = await createPasskey(rpId, `Niara ${wallet.toBase58().slice(0, 4)}`);
      const r = await proposeAction(wallet, { kind: "addPasskey", passkey: { pubkey: pk.pubkey, credentialIdHash: pk.credentialIdHash } }, "");
      setRequest(r);
      setSession({ wallet, passkeyPubkey: pk.pubkey, credentialId: pk.credentialId, rpId });
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  if (!wallet) {
    return (
      <div className="mx-auto max-w-xl">
        <PageTitle>{t.join.title}</PageTitle>
        <Notice kind="error">{t.join.noLink}</Notice>
      </div>
    );
  }
  const otherWallet = !!session && !mine;

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageTitle sub={t.join.intro}>{t.join.title}</PageTitle>
      <Card>
        <p className="mb-4 text-sm">
          {t.join.wallet}: <Mono className="text-xs">{wallet.toBase58()}</Mono>
        </p>
        <div className="space-y-3" data-testid="join" data-state={otherWallet ? "other" : state}>
          {error ? <Notice kind="error">{error}</Notice> : null}
          {otherWallet ? <Notice kind="warning">{t.join.alreadyHere}</Notice> : null}
          {!otherWallet && state === "missing" ? <Notice kind="error">{t.join.notFound}</Notice> : null}
          {!otherWallet && state === "full" ? <Notice kind="warning">{t.join.full}</Notice> : null}
          {!otherWallet && state === "new" ? (
            <Button onClick={create} busy={busy} data-testid="join-create">
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              {t.join.create}
            </Button>
          ) : null}
          {!otherWallet && state === "waiting" && request ? (
            <>
              <Notice kind="info">{t.join.waiting}</Notice>
              <ShareLink url={cosignUrl(window.location.origin, request)} message={t.cosign.shareText} shorten testId="cosign-link" />
            </>
          ) : null}
          {!otherWallet && state === "ready" ? (
            <>
              <Notice kind="success">
                <span data-testid="join-ready">{t.join.ready}</span>
              </Notice>
              <Link href="/">
                <Button>{t.join.goHome}</Button>
              </Link>
            </>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

async function credHash(credentialId: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", credentialId as BufferSource));
}
