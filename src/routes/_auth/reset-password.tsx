import { createFileRoute, Link } from "@tanstack/react-router";
import * as z from "zod";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useScopedI18n } from "@/libs/i18n";

export const Route = createFileRoute("/_auth/reset-password")({
  validateSearch: z.object({ token: z.string().optional().catch(undefined) }),
  head: () => ({ meta: [{ title: "Reset Password | Acme." }] }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const t = useScopedI18n("auth.reset_password");
  const { token } = Route.useSearch();

  if (!token) {
    return (
      <Card className="max-w-md">
        <CardHeader>
          <CardTitle className="text-lg md:text-xl">
            {t("invalid_link_title")}
          </CardTitle>
          <CardDescription className="text-xs md:text-sm">
            {t("invalid_link_description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            nativeButton={false}
            className="w-full mt-2"
            render={<Link to="/sign-in">{t("back_btn")}</Link>}
          ></Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="max-w-md">
      <CardHeader>
        <CardTitle className="text-lg md:text-xl">{t("title")}</CardTitle>
        <CardDescription className="text-xs md:text-sm">
          {t("subtitle")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ResetPasswordForm token={token} />
      </CardContent>
    </Card>
  );
}
