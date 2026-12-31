import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Without an address, a test that needs one passes only after another test has set it
GlobalRegistrator.register({ url: "http://localhost:3000/" });
