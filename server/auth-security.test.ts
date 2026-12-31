import assert from "node:assert/strict";
import test from "node:test";
import { comparePassword, hashPassword, isConfiguredAdminEmail, MIN_PASSWORD_LENGTH, toPublicUser } from "./auth.js";
import { getAuthorizeNetClientConfig, getAuthorizeNetConfig } from "./authorize-net.js";

test("hashPassword and comparePassword verify valid passwords and reject mismatches", async () => {
  const plain = "CorrectHorseBatteryStaple!2026";
  assert.ok(plain.length >= MIN_PASSWORD_LENGTH);

  const hash1 = await hashPassword(plain);
  const hash2 = await hashPassword(plain);

  // Salted scrypt hashes must include a salt separator and be unique per invocation
  assert.ok(hash1.includes("."));
  assert.notEqual(hash1, hash2);

  assert.equal(await comparePassword(plain, hash1), true);
  assert.equal(await comparePassword(plain, hash2), true);
  assert.equal(await comparePassword("WrongPassword!2026", hash1), false);
});

test("comparePassword handles malformed or empty stored hashes safely", async () => {
  assert.equal(await comparePassword("any-password", ""), false);
  assert.equal(await comparePassword("any-password", "malformed-without-dot"), false);
  assert.equal(await comparePassword("any-password", "abcd.salt"), false);
});

test("toPublicUser strips password and loginCode while preserving safe fields", () => {
  const internalUser = {
    id: 101,
    username: "anon-1a2b3c4d",
    email: "user@example.com",
    password: "hashed.secret",
    loginCode: "SECRET-CODE",
    role: "user",
    balance: 2500,
    protectedBalance: 1000,
  };

  const publicUser = toPublicUser(internalUser);
  assert.equal("password" in publicUser, false);
  assert.equal("loginCode" in publicUser, false);
  assert.equal(publicUser.id, 101);
  assert.equal(publicUser.username, "anon-1a2b3c4d");
  assert.equal(publicUser.email, "user@example.com");
  assert.equal(publicUser.balance, 2500);
});

test("getAuthorizeNetConfig and getAuthorizeNetClientConfig validate environment and redact transactionKey", () => {
  const backup = {
    env: process.env.AUTHORIZE_NET_ENVIRONMENT,
    loginId: process.env.AUTHORIZE_NET_API_LOGIN_ID,
    clientKey: process.env.AUTHORIZE_NET_CLIENT_KEY,
    txKey: process.env.AUTHORIZE_NET_TRANSACTION_KEY,
  };

  try {
    delete process.env.AUTHORIZE_NET_API_LOGIN_ID;
    delete process.env.AUTHORIZE_NET_CLIENT_KEY;
    delete process.env.AUTHORIZE_NET_TRANSACTION_KEY;
    assert.equal(getAuthorizeNetConfig(), null);
    assert.equal(getAuthorizeNetClientConfig(), null);

    process.env.AUTHORIZE_NET_ENVIRONMENT = "sandbox";
    process.env.AUTHORIZE_NET_API_LOGIN_ID = "login-id-1";
    process.env.AUTHORIZE_NET_CLIENT_KEY = "client-key-1";
    process.env.AUTHORIZE_NET_TRANSACTION_KEY = "tx-secret-key-1";

    const sandboxConfig = getAuthorizeNetConfig();
    assert.ok(sandboxConfig);
    assert.equal(sandboxConfig.environment, "sandbox");
    assert.equal(sandboxConfig.apiUrl, "https://apitest.authorize.net/xml/v1/request.api");
    assert.equal(sandboxConfig.scriptUrl, "https://jstest.authorize.net/v1/Accept.js");

    const clientConfig = getAuthorizeNetClientConfig();
    assert.ok(clientConfig);
    assert.equal("transactionKey" in clientConfig, false);
    assert.equal(clientConfig.apiLoginId, "login-id-1");
    assert.equal(clientConfig.clientKey, "client-key-1");

    process.env.AUTHORIZE_NET_ENVIRONMENT = "production";
    const prodConfig = getAuthorizeNetConfig();
    assert.ok(prodConfig);
    assert.equal(prodConfig.apiUrl, "https://api2.authorize.net/xml/v1/request.api");
    assert.equal(prodConfig.scriptUrl, "https://js.authorize.net/v1/Accept.js");

    process.env.AUTHORIZE_NET_ENVIRONMENT = "invalid-env";
    assert.equal(getAuthorizeNetConfig(), null);
  } finally {
    if (backup.env === undefined) delete process.env.AUTHORIZE_NET_ENVIRONMENT;
    else process.env.AUTHORIZE_NET_ENVIRONMENT = backup.env;
    if (backup.loginId === undefined) delete process.env.AUTHORIZE_NET_API_LOGIN_ID;
    else process.env.AUTHORIZE_NET_API_LOGIN_ID = backup.loginId;
    if (backup.clientKey === undefined) delete process.env.AUTHORIZE_NET_CLIENT_KEY;
    else process.env.AUTHORIZE_NET_CLIENT_KEY = backup.clientKey;
    if (backup.txKey === undefined) delete process.env.AUTHORIZE_NET_TRANSACTION_KEY;
    else process.env.AUTHORIZE_NET_TRANSACTION_KEY = backup.txKey;
  }
});

test("isConfiguredAdminEmail recognizes noitactv@gmail.com case-insensitively", () => {
  assert.equal(isConfiguredAdminEmail("noitactv@gmail.com"), true);
  assert.equal(isConfiguredAdminEmail("  NOITACTV@GMAIL.COM "), true);
  assert.equal(isConfiguredAdminEmail("regular@example.com"), false);
});
