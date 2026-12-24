import { createFileRoute, Link } from "@tanstack/react-router";
import { SignUpForm } from "@/components/auth/sign-up-form";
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

export const Route = createFileRoute("/_auth/sign-up")({
  head: () => ({ meta: [{ title: "Sign Up | Acme." }] }),
  component: SignUpPage,
});

function SignUpPage() {
  const t = useScopedI18n("auth");

  return (
    <div className="flex flex-col gap-6">
      <Card className="z-50  max-w-md">
        <CardHeader>
          <CardTitle className="text-lg md:text-xl">
            {t("signup.title")}
          </CardTitle>
          <CardDescription className="text-xs md:text-sm">
            {t("signup.subtitle")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SignUpForm />
        </CardContent>
        <CardFooter className="flex justify-center">
          <span className="text-sm text-muted-foreground">
            {t("already_have_account")}{" "}
            <Link to="/sign-in" className="text-primary underline">
              {t("signin.submit_btn")}
            </Link>
          </span>
        </CardFooter>
      </Card>
      <TermsPrivacyLinks />
    </div>
  );
}
