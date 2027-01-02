import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { addresses } from "./stage-release";

type Behavior = { CachePolicyId: unknown; PathPattern?: string };
type Template = {
  Parameters: Record<string, { Default?: string; NoEcho?: boolean }>;
  Conditions: Record<string, unknown>;
  Resources: {
    App: { Properties: { Timeout: number } };
    Edge: { Properties: { FunctionCode: string } };
    AssetsCache: {
      Properties: { CachePolicyConfig: Record<string, unknown> };
    };
    Distribution: {
      Properties: {
        DistributionConfig: {
          Origins: {
            CustomOriginConfig: { OriginReadTimeout: number };
            OriginCustomHeaders: unknown;
          }[];
          DefaultCacheBehavior: Behavior;
          CacheBehaviors: Behavior[];
          CustomErrorResponses: {
            ErrorCode: number;
            ErrorCachingMinTTL: number;
          }[];
        };
      };
    };
  };
  Outputs: Record<string, { Condition?: string }>;
};
const template = Bun.YAML.parse(
  readFileSync("infra/stage.yaml", "utf8"),
) as Template;
const { Resources } = template;
const { DistributionConfig: config } = Resources.Distribution.Properties;

describe("CloudFront in front of a stage", () => {
  it("is there only when asked for", () => {
    expect(template.Parameters.OriginSecret).toMatchObject({
      Default: "",
      NoEcho: true,
    });
    expect(template.Conditions).toMatchObject({
      HasCloudFront: [["OriginSecret", ""]],
    });
    const all = Object.entries<{ Condition?: string; Type: string }>(
      Resources as never,
    );
    const conditional = all
      .filter(([, { Condition }]) => Condition === "HasCloudFront")
      .map(([name]) => name);
    expect(conditional).toEqual(["Edge", "AssetsCache", "Distribution"]);
    const ofCloudFront = all
      .filter(([, { Type }]) => Type.startsWith("AWS::CloudFront::"))
      .map(([name]) => name);
    expect(ofCloudFront).toEqual(conditional);
    expect(template.Outputs.Site?.Condition).toBe("HasCloudFront");
  });

  it("sends the secret, and waits as long as the function may take", () => {
    expect(config.Origins).toHaveLength(1);
    expect(config.Origins[0]).toMatchObject({
      CustomOriginConfig: {
        OriginReadTimeout: Resources.App.Properties.Timeout,
      },
      OriginCustomHeaders: [
        { HeaderName: "x-origin-secret", HeaderValue: "OriginSecret" },
      ],
    });
  });

  it("keeps only files with a hash in their name, and only as the app says", () => {
    // AWS's own policy CachingDisabled
    expect(config.DefaultCacheBehavior.CachePolicyId).toBe(
      "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
    );
    expect(
      config.CacheBehaviors.map((b) => [b.PathPattern, b.CachePolicyId]),
    ).toEqual([["/assets/*", "AssetsCache"]]);
    expect(Resources.AssetsCache.Properties.CachePolicyConfig).toMatchObject({
      MinTTL: 0,
      DefaultTTL: 0,
    });
  });

  it("doesn't keep an error for a file that the next release brings", () => {
    for (const { ErrorCachingMinTTL } of config.CustomErrorResponses) {
      expect(ErrorCachingMinTTL).toBe(0);
    }
    expect(config.CustomErrorResponses.map((e) => e.ErrorCode)).toContain(404);
  });

  it("writes the visitor's address over what the caller sent", () => {
    const { FunctionCode } = Resources.Edge.Properties;
    const event = {
      viewer: { ip: "198.51.100.7" },
      request: {
        uri: "/a",
        headers: {
          "x-viewer-ip": {
            value: "203.0.113.66",
            multiValue: [{ value: "203.0.113.66" }, { value: "203.0.113.67" }],
          },
          accept: { value: "text/html" },
        },
      },
    };
    const sent = runInNewContext(`${FunctionCode}; handler(event)`, { event });
    expect(sent).toEqual({
      uri: "/a",
      headers: {
        "x-viewer-ip": { value: "198.51.100.7" },
        accept: { value: "text/html" },
      },
    });
  });
});

describe("the address visitors use", () => {
  const stack = (outputs: Record<string, string>) => ({
    StackName: "a",
    CreationTime: undefined,
    StackStatus: undefined,
    Outputs: Object.entries({
      Address: "https://a.lambda-url.eu-central-1.on.aws/",
      DatabaseHost: "db",
      ...outputs,
    }).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })),
  });

  it("is the function's own without CloudFront, and CloudFront's with it", () => {
    expect(addresses(stack({}))).toEqual({
      address: "https://a.lambda-url.eu-central-1.on.aws",
      cloudFront: false,
      host: "db",
    });
    expect(addresses(stack({ Site: "https://a.cloudfront.net" }))).toEqual({
      address: "https://a.cloudfront.net",
      cloudFront: true,
      host: "db",
    });
  });
});
