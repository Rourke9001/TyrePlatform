import { useEffect, useState, type ReactNode } from "react";

import { account } from "../auth/account";
import { useActor, useCanAny } from "../auth/actorContext";
import { Load } from "../office/Load";
import { PageReads } from "../office/PageReads";
import { useBranding } from "../theme/themeContext";
import { NoEntry } from "./NoEntry";
import { documentTitle, PageNameContext, RecordTitleContext } from "./pageTitle";
import "../auth/auth.css";

type Right = string | readonly string[];

export function AccountFirst({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <div className="tr-stack">
      <h1 className="auth-title" tabIndex={-1}>
        {name}
      </h1>
      <Load of={account()}>{() => null}</Load>
      {children}
    </div>
  );
}

function Entry({
  name,
  may,
  withoutAccount,
  children,
}: {
  name: string;
  may: Right;
  withoutAccount?: ReactNode;
  children: ReactNode;
}) {
  const actor = useActor();
  const can = useCanAny(typeof may === "string" ? [may] : may);
  if (actor === null) return <AccountFirst name={name}>{withoutAccount}</AccountFirst>;
  if (can) return children;
  return (
    <NoEntry title={name}>
      Your role cannot open this page. Ask a controller if you need it.
    </NoEntry>
  );
}

export function Page({
  name,
  may,
  linesAtTop,
  withoutAccount,
  children,
}: {
  name: string;
  may?: Right;
  linesAtTop?: boolean;
  withoutAccount?: ReactNode;
  children: ReactNode;
}) {
  const { branding } = useBranding();
  const [record, setRecord] = useState<string | null>(null);
  const tenant = branding.displayName;
  useEffect(() => {
    document.title = documentTitle(record ?? name, tenant);
  }, [record, name, tenant]);
  return (
    <PageNameContext value={name}>
      <RecordTitleContext value={setRecord}>
        <PageReads atTop={linesAtTop}>
          {may === undefined ? (
            children
          ) : (
            <Entry name={name} may={may} withoutAccount={withoutAccount}>
              {children}
            </Entry>
          )}
        </PageReads>
      </RecordTitleContext>
    </PageNameContext>
  );
}
