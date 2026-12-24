import { useRouter } from "@tanstack/react-router";
import { FingerprintIcon } from "lucide-react";
import { useEffect } from "react";
import { authClient } from "@/libs/auth-client";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export function PasskeyButton() {
  const router = useRouter();
  const lastMethod = authClient.getLastUsedLoginMethod();

  useEffect(() => {
    let isActive = true;

    const maybeSignIn = async () => {
      if (typeof PublicKeyCredential === "undefined") return;
      if (
        typeof PublicKeyCredential.isConditionalMediationAvailable !==
        "function"
      ) {
        return;
      }

      const supported =
        await PublicKeyCredential.isConditionalMediationAvailable();
      if (!supported || !isActive) return;

      void authClient.signIn.passkey(
        { autoFill: true },
        {
          onSuccess() {
            void router.navigate({ to: "/" });
          },
        },
      );
    };

    void maybeSignIn();

    return () => {
      isActive = false;
    };
  }, [router]);

  return (
    <Button
      variant="outline"
      className="w-full relative"
      onClick={() =>
        authClient.signIn.passkey(undefined, {
          onSuccess() {
            void router.navigate({ to: "/" });
          },
        })
      }
    >
      <FingerprintIcon />
      Use Passkey
      {lastMethod === "passkey" && (
        <Badge className="absolute right-2">Last</Badge>
      )}
    </Button>
  );
}
