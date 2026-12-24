import { useMutation } from "@tanstack/react-query";
import { UserCircleIcon } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { authClient, orThrow } from "@/libs/auth-client";
import { useScopedI18n } from "@/libs/i18n";
import { convertImageToBase64 } from "@/libs/image";
import { useUser } from "@/libs/session";

export function UserAvatar() {
  const t = useScopedI18n("account");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const user = useUser();

  const updateUserMutation = useMutation({
    mutationFn: (image: string) => orThrow(authClient.updateUser({ image })),
    onError: ({ message }) => toast.error(message),
  });

  return (
    <Card>
      <CardHeader className="gap-x-6">
        <CardTitle>{t("avatar")}</CardTitle>
        <CardDescription>{t("avatar.description")}</CardDescription>
        <CardAction>
          <Avatar
            className="flex cursor-pointer items-center justify-center size-15"
            onClick={() => {
              if ("current" in fileInputRef && fileInputRef.current) {
                fileInputRef.current.click();
              }
            }}
          >
            {updateUserMutation.isPending ? (
              <Spinner />
            ) : (
              <>
                <AvatarImage
                  className="size-15"
                  src={user?.image ?? undefined}
                />
                <AvatarFallback>
                  <UserCircleIcon className="size-5" />
                </AvatarFallback>
              </>
            )}
            <Input
              id="image"
              accept="image/*"
              ref={fileInputRef}
              type="file"
              className="hidden"
              multiple={false}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                // Some browsers clear the choice when the picker is cancelled
                if (!file) return;
                updateUserMutation.mutate(await convertImageToBase64(file));
              }}
            />
          </Avatar>
        </CardAction>
      </CardHeader>

      <CardFooter className="border-t text-muted-foreground text-sm">
        {t("avatar.message")}
      </CardFooter>
    </Card>
  );
}
