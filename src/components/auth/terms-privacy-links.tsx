export const TermsPrivacyLinks = () => {
  return (
    <div className="text-center">
      <p className="text-sm  text-muted-foreground">
        By signing in you agree to our{" "}
        <a href="/terms" className="underline">
          Terms of service
        </a>{" "}
        &{" "}
        <a href="/policy" className="underline">
          Privacy policy
        </a>
      </p>
    </div>
  );
};
