"use client";

// The warning shown next to a resolved payment key that looks like a domain or a reserved name
// (lib/alias-warning.ts). The full address is always shown next to the alias by the caller.
import { aliasWarning } from "@/lib/alias-warning";
import { useI18n } from "./providers";
import { Notice } from "./ui";

export function AliasWarningNotice({ handle, testId }: { handle: string | null; testId: string }) {
  const { t } = useI18n();
  const w = handle ? aliasWarning(handle) : null;
  if (!w) return null;
  return (
    <Notice kind="warning">
      <span data-testid={testId} data-kind={w.kind}>
        {w.kind === "domain" ? t.aliasWarning.domain(w.suffix) : t.aliasWarning.reserved(w.name)}
      </span>
    </Notice>
  );
}
