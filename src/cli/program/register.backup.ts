import type { Command } from "commander";

import { backupCommand, restoreCommand } from "../../commands/backup.js";
import {
  updateBackupCreateCommand,
  updateBackupListCommand,
  updateBackupRestoreCommand,
  updateBackupVerifyCommand,
} from "../../commands/update-backup.js";
import { defaultRuntime } from "../../runtime.js";
import { runCommandWithRuntime } from "../cli-utils.js";

export function registerBackupCommands(program: Command) {
  const backup = program
    .command("backup")
    .description(
      "Bundle config, databases, credentials, and the agent workspace into a single .zip",
    )
    .option("-o, --out <path>", "Output zip path (default: ./infinibot-backup-<timestamp>.zip)")
    .option("--workspace <dir>", "Override agent workspace dir to back up")
    .option("--skip-workspace", "Exclude the agent workspace from the backup", false)
    .option("--json", "Print a JSON summary", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await backupCommand(
          {
            out: opts.out as string | undefined,
            workspace: opts.workspace as string | undefined,
            skipWorkspace: Boolean(opts.skipWorkspace),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  // `backup` and its sub-commands all take --json, and commander gives a shared
  // flag to the PARENT: `backup create --json` printed plain text, the desktop
  // updater read that as a failed backup, and no update could install
  // (2026.12.13 – 2026.12.17). Read the flag from both levels.
  const wantsJson = (command: Command) => Boolean(command.optsWithGlobals().json);

  // Verified snapshots made automatically before every update (src/infra/update-backup.ts).
  backup
    .command("list")
    .description("List the automatic pre-update backups (newest first)")
    .option("--json", "Print JSON", false)
    .action(async (_opts, command: Command) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await updateBackupListCommand({ json: wantsJson(command) }, defaultRuntime);
      });
    });
  backup
    .command("create")
    .description("Make a verified backup of ~/.infinibot now (archive + manifest + checksums)")
    .option("--reason <reason>", "Recorded in the manifest", "manual")
    .option("--app-version <version>", "App version to record (desktop shell)")
    .option("--target-version <version>", "Version about to be installed")
    .option("--progress", "Print progress lines to stderr", false)
    .option("--json", "Print JSON", false)
    .action(async (opts, command: Command) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await updateBackupCreateCommand(
          {
            reason: String(opts.reason ?? "manual"),
            appVersion: opts.appVersion as string | undefined,
            targetVersion: opts.targetVersion as string | undefined,
            progress: Boolean(opts.progress),
            json: wantsJson(command),
          },
          defaultRuntime,
        );
      });
    });
  backup
    .command("verify [id]")
    .description("Re-check a backup's archive and every file checksum (default: newest)")
    .option("--json", "Print JSON", false)
    .action(async (id: string | undefined, _opts, command: Command) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await updateBackupVerifyCommand({ id, json: wantsJson(command) }, defaultRuntime);
      });
    });
  backup
    .command("restore [id]")
    .description(
      "Restore a pre-update backup (default: the newest). Your current data is backed up first.",
    )
    .option("--json", "Print JSON", false)
    .action(async (id: string | undefined, _opts, command: Command) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await updateBackupRestoreCommand({ id, json: wantsJson(command) }, defaultRuntime);
      });
    });

  program
    .command("restore <zip>")
    .description("Restore a backup zip produced by `infinibot backup` into this install")
    .option("--force", "Rotate any existing state/workspace dirs to .bak-* and overwrite", false)
    .option("--skip-workspace", "Do not restore the agent workspace dir", false)
    .option(
      "--workspace <dir>",
      "Override workspace target dir (default: as recorded in the backup)",
    )
    .option("--inspect", "Print the backup manifest without restoring", false)
    .option("--json", "Print a JSON summary", false)
    .action(async (zip: string, opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await restoreCommand(
          {
            zip,
            force: Boolean(opts.force),
            skipWorkspace: Boolean(opts.skipWorkspace),
            workspace: opts.workspace as string | undefined,
            inspect: Boolean(opts.inspect),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });
}
