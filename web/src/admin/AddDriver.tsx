import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { createUser, type NewUser, type TenantRole } from "../api/admin";
import { ApiError, type ErrorCode } from "../api/apiError";
import { refusalMessage } from "../api/refusal";
import { useCan } from "../auth/actorContext";
import { roleLabel } from "../domain/roles";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { Field } from "../ui/Field";
import { PageHeader } from "../ui/PageHeader";
import { Select } from "../ui/Select";
import { TextInput } from "../ui/TextInput";
import "./admin.css";

const ROLES: { value: TenantRole; label: string }[] = (
  ["DRIVER", "TECHNICIAN", "CONTROLLER", "DEPOT_MANAGER", "ORG_ADMIN"] as const
).map((value) => ({ value, label: roleLabel(value) }));

const CANNOT_BE_BROUGHT_BACK: readonly ErrorCode[] = [
  "email_taken",
  "nothing_to_reactivate",
  "reactivate_forbidden",
  "forbidden",
];

function refused(error: unknown, { reactivate }: NewUser): string {
  return refusalMessage(error, {
    speakable: [
      "email_taken",
      "email_inactive",
      "reactivate_forbidden",
      "nothing_to_reactivate",
      "staff_number_taken",
    ],
    forbidden: `You do not have permission to ${reactivate ? "bring somebody back" : "add a user"}.`,
    fallback: `Could not ${reactivate ? "bring them back" : "add a user"}. Try again, or call support if it keeps happening.`,
  });
}

function broughtBackAs({ displayName, role, staffNumber }: NewUser): string {
  const number =
    staffNumber === undefined
      ? "Their staff number stays the same."
      : `Their staff number becomes ${staffNumber}.`;
  return `Their name and role become ${displayName.trim()}, ${roleLabel(role)}. ${number}`;
}

function useCreateUser() {
  return useMutation({ mutationFn: createUser, networkMode: "always" });
}

function fieldsRefused(code: ErrorCode | null, { staffNumber }: NewUser): (keyof NewUser)[] {
  if (code === "invalid_submission") return ["email", "displayName", "staffNumber", "role"];
  if (code === "forbidden") return ["role"];
  if (code !== "staff_number_taken") return ["email"];
  return staffNumber === undefined ? ["email", "staffNumber"] : ["staffNumber"];
}

function standingRefusal(save: ReturnType<typeof useCreateUser>, typed: NewUser) {
  if (!save.isError) return [];
  const { error, variables: sent } = save;
  const code = error instanceof ApiError ? error.code : null;
  const stands = fieldsRefused(code, sent).every((field) => sent[field] === typed[field]);
  return stands ? [{ code, message: refused(error, sent) }] : [];
}

export function AddDriver() {
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [staffNumber, setStaffNumber] = useState("");
  const [role, setRole] = useState<TenantRole>("DRIVER");
  const form = useRef<HTMLFormElement>(null);
  const offerId = useId();

  const canManageUsers = useCan("ManageUsers");
  const roles = canManageUsers ? ROLES : ROLES.filter((r) => r.value === "DRIVER");

  const add = useCreateUser();
  const back = useCreateUser();
  const busy = add.isPending || back.isPending;
  const offer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    offer.current?.scrollIntoView({ block: "nearest" });
  }, [add.error]);

  const typed: NewUser = {
    email,
    displayName,
    staffNumber: staffNumber.trim() || undefined,
    role,
  };

  const refusals = back.isSuccess
    ? []
    : [back, add].flatMap((save) => standingRefusal(save, typed));
  const refusal = refusals.at(0);
  const says = (code: ErrorCode) => refusals.some((r) => r.code === code);
  const offered = says("email_inactive") && !CANNOT_BE_BROUGHT_BACK.some(says);

  function empty() {
    setEmail("");
    setDisplayName("");
    setStaffNumber("");
    setRole("DRIVER");
  }

  function submitUser(e: FormEvent) {
    e.preventDefault();
    back.reset();
    add.mutate(typed, { onSuccess: empty });
  }

  function bringBack() {
    if (form.current?.reportValidity()) {
      back.mutate({ ...typed, reactivate: true }, { onSuccess: empty });
    }
  }

  return (
    <section aria-labelledby="add-user-heading" className="adm-page tr-stack">
      <PageHeader title="Add a user" headingId="add-user-heading" />

      <Card>
        <form ref={form} className="tr-stack" onSubmit={submitUser}>
          <Field label="Email address">
            <TextInput
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              readOnly={busy}
              required
            />
          </Field>

          <Field label="Name">
            <TextInput
              id="displayName"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              readOnly={busy}
              required
            />
          </Field>

          <Field label="Staff number">
            <TextInput
              id="staffNumber"
              mono
              value={staffNumber}
              onChange={(e) => setStaffNumber(e.target.value)}
              readOnly={busy}
            />
          </Field>

          <Field label="Role">
            <Select
              id="role"
              value={role}
              onChange={(e) => setRole(e.target.value as TenantRole)}
              disabled={busy}
              required
              options={roles}
            />
          </Field>

          <div>
            <Button
              variant="primary"
              type="submit"
              loading={add.isPending}
              disabled={back.isPending}
            >
              {add.isPending ? "Adding…" : "Add user"}
            </Button>
          </div>
        </form>
      </Card>

      {refusal && <Banner tone="critical" title={refusal.message} />}
      {offered && (
        <div ref={offer} className="adm-offer">
          {displayName.trim() !== "" && !says("staff_number_taken") && (
            <p id={offerId}>{broughtBackAs(typed)}</p>
          )}
          <Button aria-describedby={offerId} loading={back.isPending} onClick={bringBack}>
            Bring {email} back
          </Button>
        </div>
      )}
      <p role="status">
        {add.isSuccess &&
          `${add.data.displayName} is added. They cannot sign in yet. We link their sign-in by hand first, and tell you when it is done.`}
        {back.isSuccess && `${back.data.displayName} was brought back.`}
      </p>
    </section>
  );
}
