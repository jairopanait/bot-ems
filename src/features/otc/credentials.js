const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, createCipheriv, createDecipheriv } = require("node:crypto");

// Encrypt the T1 login digest and pending Google writes in separate AES-256-GCM stores.
// The random master key stays on the persistent volume, never in source or logs.
function encryptedStore(dataDir, guildId, valid) {
  const directory = path.resolve(dataDir, "otc-private");
  const keyFile = path.join(directory, "master.key");
  const vaultFile = path.join(directory, "credentials.json");
  function read() {
    try { return JSON.parse(fs.readFileSync(vaultFile, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return {}; throw new Error("No se pudo leer el almacén OTC."); }
  }
  function key(create = false) {
    try {
      const value = fs.readFileSync(keyFile);
      if (value.length !== 32) throw new Error("Invalid key");
      return value;
    } catch (error) {
      if (error.code !== "ENOENT" || !create || Object.keys(read()).length) throw new Error("La clave del almacén OTC no está disponible.");
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.chmodSync(directory, 0o700);
      try { fs.writeFileSync(keyFile, randomBytes(32), { mode: 0o600, flag: "wx" }); }
      catch (writeError) { if (writeError.code !== "EEXIST") throw new Error("No se pudo crear la clave OTC."); }
      return key();
    }
  }
  function save(records) {
    const temporary = `${vaultFile}.${randomBytes(8).toString("hex")}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(records), { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, vaultFile);
  }
  const identity = (userId) => `${guildId}:${userId}`;
  return {
    get(userId) {
      const record = read()[identity(userId)];
      if (!record) return null;
      try {
        const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(record.iv, "base64"));
        decipher.setAAD(Buffer.from(identity(userId)));
        decipher.setAuthTag(Buffer.from(record.tag, "base64"));
        const value = Buffer.concat([decipher.update(Buffer.from(record.data, "base64")), decipher.final()]).toString("utf8");
        if (!valid(value)) throw new Error("Invalid credential");
        return value;
      } catch { throw new Error("No se pudo descifrar el acceso OTC guardado."); }
    },
    remove(userId) {
      const records = read();
      if (!records[identity(userId)]) return;
      delete records[identity(userId)];
      save(records);
    },
    listUserIds() {
      const prefix = `${guildId}:`;
      return Object.keys(read()).filter((entry) => entry.startsWith(prefix)).map((entry) => entry.slice(prefix.length));
    },
    set(userId, credential) {
      if (!valid(credential)) throw new Error("Credencial OTC no válida.");
      const masterKey = key(true);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
      cipher.setAAD(Buffer.from(identity(userId)));
      const data = Buffer.concat([cipher.update(credential, "utf8"), cipher.final()]);
      const records = read();
      records[identity(userId)] = { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
      save(records);
    }
  };
}
function createCredentialStore(dataDir, guildId) {
  return encryptedStore(dataDir, guildId, value => /^[a-f0-9]{32}$/.test(value));
}

function createSyncStore(dataDir, guildId, book) {
  // Separate key, nonce space and storage from the employee login vault.
  return encryptedStore(path.join(dataDir, "otc-private", "sheets"), guildId + ":" + book,
    value => typeof value === "string" && value.length > 0 && value.length <= 2048);
}

module.exports = { createCredentialStore, createSyncStore };
