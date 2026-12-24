import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { authClient, orThrow } from "@/libs/auth-client";
import { useScopedI18n } from "@/libs/i18n";

export function DeleteAccount() {
  const [value, setValue] = useState("");

  const t = useScopedI18n("account");

  const deleteUserMutation = useMutation({
    onError: ({ message }) => toast.error(message),
    mutationFn: () =>
      orThrow(authClient.deleteUser({ callbackURL: "/sign-in" })),
    onSuccess: async () => {
      toast.info(
        "A confirmation email has been sent to your address. Please check your inbox to confirm account deletion.",
      );
    },
  });

  return (
    <Card className="border-destructive">
      <CardHeader>
        <CardTitle>{t("delete")}</CardTitle>
        <CardDescription>{t("delete.description")}</CardDescription>
      </CardHeader>
      <CardFooter className="border-t text-muted-foreground text-sm justify-between">
        <div />

        <AlertDialog>
          <AlertDialogTrigger
            render={<Button variant="destructive">Delete</Button>}
          ></AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("delete.confirm_title")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("delete.confirm_description")}
              </AlertDialogDescription>
            </AlertDialogHeader>

            <div className="mt-2 flex flex-col gap-2">
              <Label htmlFor="confirm-delete">
                Type <span className="font-medium">DELETE</span> to confirm.
              </Label>
              <Input
                id="confirm-delete"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </div>

            <AlertDialogFooter>
              <AlertDialogCancel>
                {t("delete.confirm_cancel")}
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={() => deleteUserMutation.mutate()}
                disabled={value !== "DELETE"}
              >
                {deleteUserMutation.isPending ? (
                  <Spinner />
                ) : (
                  t("delete.confirm_continue")
                )}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardFooter>
    </Card>
  );
}
