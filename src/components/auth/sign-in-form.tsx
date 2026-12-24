import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "@tanstack/react-router";
import { useRouter } from "@tanstack/react-router";
import { APIError } from "better-auth";
import { useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import * as z from "zod";
import { authClient } from "@/libs/auth-client";
import { browserLogger as logger } from "@/libs/browser-logger";
import { useScopedI18n } from "@/libs/i18n";
import { safeReturnPath } from "@/libs/safe-return-path";
import { Button } from "../ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

const formSchema = z.object({
  email: z.email(),
  password: z.string(),
  rememberMe: z.boolean().optional(),
});

export const SignInForm = ({ returnTo }: { returnTo?: string }) => {
  const [isPending, startTransition] = useTransition();

  const router = useRouter();
  const t = useScopedI18n("auth.signin");

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      email: "",
      password: "",
    },
  });

  const onSubmit = (values: z.infer<typeof formSchema>) => {
    startTransition(async () => {
      try {
        const { data, error } = await authClient.signIn.email({
          email: values.email,
          password: values.password,
          rememberMe: values.rememberMe,
        });

        if (error) {
          logger.error(error.statusText, new Error(error.message));
          toast.error(error.message);
          return;
        }

        if ("twoFactorRedirect" in data) void router.navigate({ to: "/2fa" });
        else void router.navigate({ href: safeReturnPath(returnTo) });
      } catch (error) {
        if (error instanceof APIError) {
          logger.error(error.message, error);
          toast.error(error.message);
        }
      }
    });
  };

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
      <FieldGroup>
        <Controller
          name="email"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="email">{t("email_fld")}</FieldLabel>
              <Input
                {...field}
                id="email"
                type="email"
                aria-invalid={fieldState.invalid}
                placeholder="m@example.com"
                autoComplete="email webauthn"
              />
              {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
            </Field>
          )}
        />
        <Controller
          name="password"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid}>
              <div className="flex items-center">
                <FieldLabel htmlFor="password">{t("password_fld")}</FieldLabel>
                <Link
                  to="/forgot-password"
                  className="ml-auto inline-block text-sm underline"
                >
                  {t("forgot_link")}
                </Link>
              </div>
              <Input
                {...field}
                id="password"
                aria-invalid={fieldState.invalid}
                type="password"
                placeholder="********"
                autoComplete="current-password webauthn"
              />
              {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
            </Field>
          )}
        />

        <Button type="submit" className="w-full mt-2" disabled={isPending}>
          {isPending ? <Spinner /> : <p> {t("submit_btn")} </p>}
        </Button>
      </FieldGroup>
    </form>
  );
};
