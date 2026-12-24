import { createFileRoute, Link } from "@tanstack/react-router";
import * as z from "zod";
import { PasskeyButton } from "@/components/auth/passkey-button";
import { SignInForm } from "@/components/auth/sign-in-form";
import { TermsPrivacyLinks } from "@/components/auth/terms-privacy-links";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useScopedI18n } from "@/libs/i18n";

export const Route = createFileRoute("/_auth/sign-in")({
  validateSearch: z.object({
    return_to: z.string().optional().catch(undefined),
  }),
  head: () => ({ meta: [{ title: "Sign In | Acme." }] }),
  component: SignInPage,
});

function SignInPage() {
  const t = useScopedI18n("auth");
  const { return_to } = Route.useSearch();

  return (
    <div className="flex flex-col gap-6">
      <Card className="max-w-md">
        <CardHeader>
          <CardTitle className="text-lg md:text-xl">
            {t("signin.title")}
          </CardTitle>
          <CardDescription className="text-xs md:text-sm">
            {t("signin.subtitle")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <SignInForm returnTo={return_to} />
          <PasskeyButton />
        </CardContent>
        <CardFooter className="flex justify-center">
          <span className="text-sm text-muted-foreground">
            {t("no_account")}{" "}
            <Link to="/sign-up" className="text-primary underline">
              {t("signup.submit_btn")}
            </Link>
          </span>
        </CardFooter>
      </Card>
      <TermsPrivacyLinks />
    </div>
  );
}
