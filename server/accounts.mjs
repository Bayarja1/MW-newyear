import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { readFileSync, writeFileSync, chmodSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { openDatabase } from "./database.mjs";
import { hashPassword } from "./app.mjs";
import { prepareImport, insertImport, accessCsv } from './people.mjs';
export { parseCsv } from './people.mjs';
const dir = process.env.DATA_DIR || "./data";
const store = openDatabase(dir);
const { db, one, run } = store;
try {
    if (process.argv[2] === "import") {
        const source = process.argv[3], destination = process.argv[4];
        if (!source || !destination)
            throw Error("pnpm accounts:import employees.csv private-access.csv");
        const records = await prepareImport(readFileSync(source, 'utf8'), store, hashPassword);
        insertImport(store, records, () => {
            writeFileSync(destination, accessCsv(records), { mode: 0o600, flag: 'wx' });
            chmodSync(destination, 0o600);
        });
        console.log(`${records.length} эрх үүсгэлээ. Нэвтрэх мэдээлэл зөвхөн таны заасан хувийн CSV-д хадгалагдлаа. Имэйл илгээгээгүй.`);
    }
    else {
        if (one("SELECT id FROM users WHERE role='admin'"))
            throw Error("Админ аль хэдийн байна.");
        let muted = false;
        const output = new Writable({
            write(chunk, encoding, callback) {
                if (!muted)
                    process.stdout.write(chunk);
                callback();
            },
        });
        const prompt = createInterface({ input: process.stdin, output, terminal: true });
        try {
            const username = (await prompt.question("Админы нэвтрэх нэр (латин): ")).trim().toLowerCase();
            const name = (await prompt.question("Админы нэр: ")).trim();
            process.stdout.write("Нууц үг (10+ тэмдэгт): ");
            muted = true;
            const password = (await prompt.question("")).trim();
            muted = false;
            process.stdout.write("\n");
            if (!/^[a-z0-9._@-]{3,80}$/.test(username) ||
                name.length < 2 ||
                password.length < 10 ||
                password.length > 128)
                throw Error("Нэр эсвэл нууц үгийн шаардлага хангаагүй.");
            run("INSERT INTO users(id,username,name,role,password) VALUES(?,?,?,'admin',?)", randomUUID(), username, name, await hashPassword(password));
            console.log("Админ үүсгэлээ. Вебийн нэвтрэх цонхоор орно уу.");
        }
        finally {
            prompt.close();
        }
    }
}
catch (e) {
    console.error(e.message);
    process.exitCode = 1;
}
finally {
    db.close();
}
