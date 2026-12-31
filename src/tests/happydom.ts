import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Without an address, a test that needs one passes only after another test has set it
GlobalRegistrator.register({ url: "http://localhost:3000/" });

// Code under test can't end the run as if it had passed
const exit = process.exit.bind(process);
const failRun = () => {
  console.error(new Error("process.exit was called during the tests"));
  return exit(1);
};
// Bun also has Node's undocumented `reallyExit`
Object.assign(process, { exit: failRun, reallyExit: failRun });
