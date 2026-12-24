import { createFileRoute } from "@tanstack/react-router";
import { BackupCodeForm } from "@/components/auth/backup-code-form";
import { VerifyTotpForm } from "@/components/auth/verify-totp-form";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useScopedI18n } from "@/libs/i18n";

export const Route = createFileRoute("/_auth/2fa")({
  head: () => ({ meta: [{ title: "Login | Acme." }] }),
  component: TwoFactorPage,
});

function TwoFactorPage() {
  const t = useScopedI18n("account.security.two_factor");

  return (
    <div className="flex flex-col gap-6">
      <Card className="max-w-md">
        <CardHeader>
          <CardTitle>{t("access.title")}</CardTitle>
          <CardDescription>{t("access.description")}</CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="totp">
            <TabsList className="grid w-full grid-cols-2 mb-4">
              <TabsTrigger value="totp">{t("access.app_tab")}</TabsTrigger>
              <TabsTrigger value="backup">{t("access.backup_tab")}</TabsTrigger>
            </TabsList>

            <TabsContent value="totp">
              <VerifyTotpForm />
            </TabsContent>

            <TabsContent value="backup">
              <BackupCodeForm />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
}
