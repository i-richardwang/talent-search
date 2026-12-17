import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { listAccounts, manageAccount } from "#/capabilities/admin/accounts";
import { MODULE_MANIFEST } from "#/kernel/modules";
import { pool } from "#/platform/db";
import { moduleEnabled } from "#/platform/runtime/deployment";

const USAGE = `用法：
  bun run auth:user list
  bun run auth:user create --username 用户名 --org 组织 [--org 组织…] [--name 显示名称] [--role user|admin] [--pool-access none|read|operate]
  bun run auth:user set-pool-access --username 用户名 --pool-access none|read|operate
  bun run auth:user set-scope --username 用户名 --org 组织 [--org 组织…]
  bun run auth:user reset-password --username 用户名
  bun run auth:user set-role --username 用户名 --role user|admin
  bun run auth:user disable --username 用户名
  bun run auth:user enable --username 用户名

组织写完整的部门路径，级与级之间用「>」，要加引号，如 --org "示例科技>技术中心"；写最上一级（集团）就是全部有部门的人。`;

const { values, positionals } = parseArgs({
	args: process.argv.slice(2),
	allowPositionals: true,
	options: {
		username: { type: "string" },
		name: { type: "string" },
		"pool-access": { type: "string" },
		role: { type: "string" },
		org: { type: "string", multiple: true },
	},
});

/** 未启用外部人才库时档位照常保存，提醒管理员要启用后才生效。 */
function withPoolNotice(done: string): string {
	if (moduleEnabled("pool")) return done;
	return `${done}\n当前部署没有启用「${MODULE_MANIFEST.pool.label}」，外部人才库权限已保存，启用后生效`;
}

async function askPassword(): Promise<string> {
	if (!process.stdin.isTTY)
		throw new Error("请在交互终端运行，密码不会回显，也不接受命令行参数");
	let muted = false;
	const output = new Writable({
		write(chunk, _encoding, done) {
			if (!muted) process.stdout.write(chunk);
			done();
		},
	});
	const terminal = createInterface({
		input: process.stdin,
		output,
		terminal: true,
	});
	const ask = async (prompt: string) => {
		process.stdout.write(prompt);
		muted = true;
		try {
			return await terminal.question("");
		} finally {
			muted = false;
			process.stdout.write("\n");
		}
	};
	try {
		const password = await ask("密码（12–128 个字符）：");
		if (password !== (await ask("再输入一次：")))
			throw new Error("两次密码不一致，未作修改");
		return password;
	} finally {
		terminal.close();
	}
}

async function run(): Promise<string> {
	const [action, ...rest] = positionals;
	const { username, name, role, org } = values;
	const given = Object.keys(values).sort().join(" ");
	const takes = (...options: string[]) => {
		if (rest.length > 0 || given !== options.sort().join(" "))
			throw new Error(USAGE);
	};
	const need = (value: string | undefined) => {
		if (!value) throw new Error(USAGE);
		return value;
	};
	switch (action) {
		case "list": {
			takes();
			const lines: string[] = [];
			for (let page = 1, pages = 1; page <= pages; page++) {
				const table = await listAccounts("", page);
				pages = table.pages;
				for (const account of table.rows)
					lines.push(
						[
							account.username,
							account.name,
							account.admin ? "管理员" : "普通用户",
							account.admin ? "operate" : account.poolAccess,
							account.orgs.join("、") || "没有数据范围",
							account.disabled ? "已停用" : "",
						]
							.filter(Boolean)
							.join("\t"),
					);
			}
			return lines.join("\n");
		}
		case "create": {
			if (rest.length > 0 || !org?.length) throw new Error(USAGE);
			const account = {
				action,
				username: need(username),
				name,
				role,
				orgs: org,
				poolAccess: values["pool-access"],
			};
			const password = await askPassword();
			const done = `已创建账号：${await manageAccount({ ...account, password })}`;
			return account.poolAccess && account.poolAccess !== "none"
				? withPoolNotice(done)
				: done;
		}
		case "reset-password": {
			takes("username");
			const account = { action, username: need(username) };
			const password = await askPassword();
			return `已重置密码并撤销全部登录：${await manageAccount({ ...account, password })}`;
		}
		case "set-pool-access":
			takes("username", "pool-access");
			return withPoolNotice(
				await manageAccount({
					action,
					username: need(username),
					poolAccess: need(values["pool-access"]),
				}),
			);
		case "set-role":
			takes("role", "username");
			return `已修改角色：${await manageAccount({
				action,
				username: need(username),
				role: need(role),
			})}`;
		case "set-scope":
			takes("org", "username");
			return `已修改数据范围：${await manageAccount({
				action,
				username: need(username),
				orgs: org ?? [],
			})}`;
		case "disable":
			takes("username");
			return `已停用并撤销全部登录：${await manageAccount({
				action,
				username: need(username),
			})}`;
		case "enable":
			takes("username");
			return `已恢复：${await manageAccount({
				action,
				username: need(username),
			})}`;
		default:
			throw new Error(USAGE);
	}
}

try {
	console.log(await run());
} catch (error) {
	console.error(error instanceof Error ? error.message : "账号操作失败");
	process.exitCode = 1;
} finally {
	await pool.end();
}
