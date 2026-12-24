import { createFileRoute } from "@tanstack/react-router";
import { KeyIcon, LockIcon, TriangleAlertIcon, UserIcon } from "lucide-react";
import { ApiKeyManagement } from "@/components/auth/account/api-key-management";
import { ChangeEmail } from "@/components/auth/account/change-email";
import { DeleteAccount } from "@/components/auth/account/delete-account";
import { DisplayName } from "@/components/auth/account/display-name";
import { PasskeyManagement } from "@/components/auth/account/passkey-management";
import { SessionManagement } from "@/components/auth/account/session-managment";
import { TwoFactor } from "@/components/auth/account/two-factor";
import { UpdatePassword } from "@/components/auth/account/update-password";
import { UserAvatar } from "@/components/auth/account/user-avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { authClient, orThrow } from "@/libs/auth-client";
import { useScopedI18n } from "@/libs/i18n";

export const Route = createFileRoute("/_app/_authed/account")({
  head: () => ({ meta: [{ title: "Account | Acme" }] }),
  loader: async () => {
    const [sessions, passkeys, apiKeys] = await Promise.all([
      orThrow(authClient.listSessions()),
      orThrow(authClient.passkey.listUserPasskeys()),
      orThrow(authClient.apiKey.list()),
    ]);
    return { sessions, passkeys, apiKeys: apiKeys.apiKeys };
  },
  component: AccountPage,
});

function AccountPage() {
  const { sessions, passkeys, apiKeys } = Route.useLoaderData();
  const { session } = Route.useRouteContext();
  const t = useScopedI18n("account");

  return (
    <main className="max-w-lg w-full mx-auto p-4">
      <Tabs className="space-y-2" defaultValue="profile">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="profile">
            <UserIcon size={16} aria-hidden="true" />
            <span className="max-sm:hidden">{t("profile")}</span>
          </TabsTrigger>
          <TabsTrigger value="security">
            <LockIcon size={16} aria-hidden="true" />
            <span className="max-sm:hidden">{t("security")}</span>
          </TabsTrigger>
          <TabsTrigger value="api_keys">
            <KeyIcon size={16} aria-hidden="true" />
            <span className="max-sm:hidden">{t("api_keys")}</span>
          </TabsTrigger>
          <TabsTrigger value="danger">
            <TriangleAlertIcon size={16} aria-hidden="true" />
            <span className="max-sm:hidden">{t("danger")}</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="profile">
          <div className="text-muted-foreground space-y-4">
            <UserAvatar />
            <DisplayName />
            <ChangeEmail />
          </div>
        </TabsContent>
        <TabsContent value="security">
          <div className="text-muted-foreground space-y-4">
            <UpdatePassword />
            <TwoFactor />
            <PasskeyManagement passkeys={passkeys} />
            <SessionManagement
              sessions={sessions}
              currentSession={session.session}
            />
          </div>
        </TabsContent>
        <TabsContent value="api_keys">
          <ApiKeyManagement apiKeys={apiKeys} />
        </TabsContent>
        <TabsContent value="danger">
          <DeleteAccount />
        </TabsContent>
      </Tabs>
    </main>
  );
}
