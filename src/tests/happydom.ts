import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Without an address, a test that needs one passes only after another test has set it
GlobalRegistrator.register({ url: "http://localhost:3000/" });

// Code under test can't end the run as if it had passed. Bun's `process.exit` calls the undocumented
// `process.reallyExit`, so both are replaced, and the original of that one ends the run
const { reallyExit } = process as unknown as {
  reallyExit: (code: number) => never;
};
const failRun = () => {
  console.error(new Error("process.exit was called during the tests"));
  return reallyExit.call(process, 1);
};
Object.assign(process, { exit: failRun, reallyExit: failRun });
