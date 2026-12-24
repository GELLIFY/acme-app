import { expect, test } from "bun:test";
import { act, render, screen } from "@/tests/test-utils";
import { PasskeyManagement } from "./passkey-management";

test("shows the creation date in the app's language and names the delete button", async () => {
  await act(async () => {
    render(
      <PasskeyManagement
        passkeys={[
          {
            id: "passkey-1",
            name: "Laptop",
            publicKey: "key",
            userId: "user-1",
            credentialID: "credential-1",
            counter: 0,
            deviceType: "singleDevice",
            backedUp: false,
            createdAt: new Date("2026-03-25T23:30:00Z"),
          },
        ]}
      />,
    );
  });

  expect(screen.getByText("Creata il 25/03/2026")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Elimina Passkey" }),
  ).toBeInTheDocument();
});
