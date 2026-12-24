import { afterEach, expect, it, spyOn } from "bun:test";

import { queryClient } from "./query-client";
import { sessionQuery } from "./session";

const fetchSpy = spyOn(globalThis, "fetch");

afterEach(() => {
  queryClient.clear();
  fetchSpy.mockReset();
});

function signInAs(id: string | null) {
  fetchSpy.mockResolvedValueOnce(Response.json(id && { user: { id } }));
  return queryClient.fetchQuery({ ...sessionQuery, staleTime: 0 });
}

it("forgets the data of the previous user", async () => {
  await signInAs("ada");
  queryClient.setQueryData(["todos"], ["Ada's secret"]);

  await signInAs("ada");
  expect(queryClient.getQueryData<string[]>(["todos"])).toBeDefined();

  await signInAs(null);
  expect(queryClient.getQueryData<string[]>(["todos"])).toBeUndefined();
});
