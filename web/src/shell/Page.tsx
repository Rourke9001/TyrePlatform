import { useEffect, useState, type ReactNode } from "react";

import { account } from "../auth/account";
import { useActor, useCanAny } from "../auth/actorContext";
import { Load } from "../office/Load";
import { PageReads } from "../office/PageReads";
import { useBranding } from "../theme/themeContext";
import { NoEntry } from "./NoEntry";
import { documentTitle, RecordTitleContext } from "./pageTitle";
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

function Entry({ name, may, children }: { name: string; may: Right; children: ReactNode }) {
  const actor = useActor();
  const can = useCanAny(typeof may === "string" ? [may] : may);
  if (actor === null) return <AccountFirst name={name} />;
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
  children,
}: {
  name: string;
  may?: Right;
  linesAtTop?: boolean;
  children: ReactNode;
}) {
  const { branding } = useBranding();
  const [record, setRecord] = useState<string | null>(null);
  const tenant = branding.displayName;
  useEffect(() => {
    document.title = documentTitle(record ?? name, tenant);
  }, [record, name, tenant]);
  return (
    <RecordTitleContext value={setRecord}>
      <PageReads atTop={linesAtTop}>
        {may === undefined ? (
          children
        ) : (
          <Entry name={name} may={may}>
            {children}
          </Entry>
        )}
      </PageReads>
    </RecordTitleContext>
  );
}
