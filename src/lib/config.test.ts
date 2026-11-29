import { afterEach, describe, expect, it } from "vitest";
import { dayKey, getConfig } from "./config";

const KEYS = ["RATE_IP_PER_HOUR", "PORT", "DATA_DIR", "MODEL_BASE_URL"] as const;

afterEach(() => {
  for (const k of KEYS) delete process.env[k];
});

describe("getConfig", () => {
  it("没有环境变量时用默认值", () => {
    const c = getConfig();
    expect(c.rateIpPerHour).toBe(20);
    expect(c.port).toBe(3000);
    expect(c.dataDir).toBe("./data");
  });

  it("环境变量能覆盖默认值", () => {
    process.env.RATE_IP_PER_HOUR = "7";
    process.env.DATA_DIR = "/tmp/x";
    expect(getConfig().rateIpPerHour).toBe(7);
    expect(getConfig().dataDir).toBe("/tmp/x");
  });

  it("非法的环境变量回退到默认值", () => {
    process.env.PORT = "abc";
    process.env.RATE_IP_PER_HOUR = "-3";
    expect(getConfig().port).toBe(3000);
    expect(getConfig().rateIpPerHour).toBe(20);
  });

  it("模型地址末尾的斜杠会被去掉", () => {
    process.env.MODEL_BASE_URL = "https://example.test/api/";
    expect(getConfig().modelBaseUrl).toBe("https://example.test/api");
  });
});

describe("dayKey", () => {
  it("按北京时间换日", () => {
    expect(dayKey(Date.UTC(2026, 10, 28, 17, 0))).toBe("2026-11-29"); // 北京 11-29 01:00
    expect(dayKey(Date.UTC(2026, 10, 28, 15, 59))).toBe("2026-11-28"); // 北京 11-28 23:59
  });
});
