// Assemble all verified targets, write SHA256SUMS, then upload once into one draft release.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { releaseAssets, releasePlatforms, requireFile } from "./collect-assets.mjs";
import { channelOf } from "./config.mjs";
import { serverAsset, serverSystems } from "./servers.mjs";
import { workspaceVersion } from "./version.mjs";

// SHA256SUMS uses the GNU coreutils format (`sha256sum -c SHA256SUMS`; on Windows compare with
// `Get-FileHash <file> -Algorithm SHA256`).
const CHECKSUMS_FILE = "SHA256SUMS";

function hashFile(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/** `<hex>  <name>` lines sorted by name; the checksums file never lists itself. */
function formatChecksums(entries) {
  const lines = entries
    .filter(({ name }) => name !== CHECKSUMS_FILE)
    .map(({ name, sha256 }) => {
      if (!/^[0-9a-f]{64}$/.test(sha256)) {
        throw new Error(`${name}: not a SHA-256 digest`);
      }
      if (/[\r\n\\]/.test(name)) {
        throw new Error(`${name}: unsupported character in asset name`);
      }
      return { name, line: `${sha256}  ${name}` };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return lines.map(({ line }) => `${line}\n`).join("");
}

// The selected platforms' files and (unless disabled) every remote server must be present, and
// nothing else.
function releaseFiles({ version, tag, directory, platforms, includeServers }) {
  if (tag !== `v${version}`) throw new Error(`Tag ${tag} does not match the VERSION file ${version}`);
  const files = [
    ...platforms.flatMap((platform) =>
      releaseAssets(platform, version).map((spec) => spec.name)),
    ...(includeServers ? serverSystems.map((system) => serverAsset(version, system)) : []),
  ];
  for (const name of files) requireFile(join(directory, name));
  const allowed = new Set([...files, CHECKSUMS_FILE]);
  for (const name of readdirSync(directory)) {
    if (!allowed.has(name)) throw new Error(`unexpected release asset: ${name}`);
  }
  return files.sort();
}

async function assembleRelease(options) {
  const files = releaseFiles(options);
  const entries = await Promise.all(files.map(async (name) => ({ name, sha256: await hashFile(join(options.directory, name)) })));
  writeFileSync(join(options.directory, CHECKSUMS_FILE), formatChecksums(entries));
  return [...files, CHECKSUMS_FILE];
}

function existingDraft(releases, tag) {
  const matches = releases.filter((release) => release.tag_name === tag);
  if (matches.length > 1) throw new Error(`${tag} has multiple releases; remove the duplicate drafts before retrying`);
  if (matches[0] && !matches[0].draft) throw new Error(`${tag} is already published; refusing to replace its assets`);
  return matches[0];
}

export function releaseNotes(version, { tag = `v${version}`, repository = "lzwdot/Winc", platforms = releasePlatforms, includeServers = true } = {}) {
  const stem = `Winc-${version}`;
  const base = `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}`;
  const link = (label, file) => `[${label}](${base}/${encodeURIComponent(file)})`;
  const include = (platform) => platforms.includes(platform);
  const archX64 = releaseAssets("linux-x64", version).find((asset) => asset.directory === "arch");
  const archArm64 = releaseAssets("linux-arm64", version).find((asset) => asset.directory === "arch");
  const linuxX64 = [
    link("AppImage", `${stem}-linux-x64.AppImage`),
    link(".deb", `${stem}-linux-x64.deb`),
    link(".rpm", `${stem}-linux-x64.rpm`),
    ...(archX64 ? [link("Arch", archX64.name)] : []),
  ].join(" · ");
  const linuxArm64 = [
    link("AppImage", `${stem}-linux-arm64.AppImage`),
    link(".deb", `${stem}-linux-arm64.deb`),
    link(".rpm", `${stem}-linux-arm64.rpm`),
    ...(archArm64 ? [link("Arch", archArm64.name)] : []),
  ].join(" · ");
  const sections = [];
  if (include("macos-arm64") || include("macos-x64")) {
    const rows = [
      include("macos-arm64") ? `| Apple silicon (arm64) | ${link(`${stem}-macos-arm64.dmg`, `${stem}-macos-arm64.dmg`)} |` : "",
      include("macos-x64") ? `| Intel (x86_64) | ${link(`${stem}-macos-x64.dmg`, `${stem}-macos-x64.dmg`)} |` : "",
    ].filter(Boolean).join("\n");
    sections.push(`#### macOS

| Architecture | Installer |
| --- | --- |
${rows}`);
  }
  if (include("windows-x64") || include("windows-arm64")) {
    const rows = [
      include("windows-x64") ? `| x86_64 | ${link("Setup (.exe)", `${stem}-windows-x64-setup.exe`)} | ${link("MSI (.msi)", `${stem}-windows-x64.msi`)} | ${link("Portable (.zip)", `${stem}-windows-x64-portable.zip`)} |` : "",
      include("windows-arm64") ? `| ARM64 | ${link("Setup (.exe)", `${stem}-windows-arm64-setup.exe`)} | ${link("MSI (.msi)", `${stem}-windows-arm64.msi`)} | ${link("Portable (.zip)", `${stem}-windows-arm64-portable.zip`)} |` : "",
    ].filter(Boolean).join("\n");
    sections.push(`#### Windows

| Architecture | Installer (Recommended) | MSI | Portable |
| --- | --- | --- | --- |
${rows}`);
  }
  if (include("linux-x64") || include("linux-arm64")) {
    const rows = [
      include("linux-x64") ? `| x86_64 | ${linuxX64} |` : "",
      include("linux-arm64") ? `| ARM64 | ${linuxArm64} |` : "",
    ].filter(Boolean).join("\n");
    sections.push(`#### Linux

| Architecture | Packages |
| --- | --- |
${rows}`);
  }
  const header = channelOf(version) === "stable"
    ? `<!-- Write English release notes above <details> and Simplified Chinese inside <details>. -->

<details>
<summary>中文更新日志</summary>

</details>

`
    : "";
  const serverNote = includeServers ? ", and `winc-server-*` are the remote servers downloaded automatically for SSH hosts" : "";
  return `${header}### ⏬ Download

${sections.join("\n\n")}

Checksums are in ${link("SHA256SUMS", "SHA256SUMS")}. The signed \`appcast-*.xml\` files are the in-app update feeds${serverNote}.
`;
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag) => args[args.indexOf(flag) + 1];
  for (const flag of ["--tag", "--sha", "--dir"]) {
    if (!args.includes(flag) || !value(flag)) throw new Error(`missing ${flag}`);
  }
  const tag = value("--tag");
  const sha = value("--sha");
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("--sha must be an immutable Git commit");
  const publish = args.includes("--publish");
  const keepNightly = args.includes("--keep-nightly") ? Number(value("--keep-nightly")) : 0;
  const repository = process.env.GH_REPO;
  const directory = value("--dir");
  const version = workspaceVersion(process.cwd());
  const channel = channelOf(version);
  const selectedPlatforms = args.includes("--platforms")
    ? value("--platforms").split(",").map((platform) => platform.trim()).filter(Boolean)
    : releasePlatforms;
  if (selectedPlatforms.length === 0) throw new Error("--platforms must name at least one platform");
  const unknownPlatforms = selectedPlatforms.filter((platform) => !releasePlatforms.includes(platform));
  if (unknownPlatforms.length) throw new Error(`unsupported release platform: ${unknownPlatforms.join(", ")}`);
  if (new Set(selectedPlatforms).size !== selectedPlatforms.length) throw new Error("duplicate --platforms entry");
  const includeServers = !args.includes("--without-servers");
  if (keepNightly > 0 && channel !== "nightly") {
    throw new Error("--keep-nightly is allowed only for nightly releases");
  }
  const files = await assembleRelease({ version, tag, directory, platforms: selectedPlatforms, includeServers });
  // A dry run exercises manifest/checksum generation without a GitHub write.
  if (args.includes("--dry-run")) {
    console.log(files.join("\n"));
    return;
  }
  const gh = (args, input) => execFileSync("gh", args, { encoding: "utf8", input, maxBuffer: 16 * 1024 * 1024 });
  const ref = process.env.GITHUB_REF ?? "";
  let tagSha = null;
  try {
    // Resolve the actual tag, including annotated tags, never a same-named branch.
    const commit = JSON.parse(gh(["api", `repos/${repository}/commits/${encodeURIComponent(`refs/tags/${tag}`)}`]));
    tagSha = commit.sha;
  } catch {
    tagSha = null;
  }
  const untaggedMain = ref === "refs/heads/main";
  if (ref === `refs/tags/${tag}`) {
    if (!tagSha) throw new Error(`${tag} does not exist on GitHub`);
    if (tagSha !== sha) throw new Error(`${tag} moved since the build started (${sha} -> ${tagSha})`);
  } else if (untaggedMain) {
    if (tagSha) throw new Error(`${tag} is already tagged on GitHub (${tagSha}); raise VERSION before releasing`);
  } else {
    throw new Error(`refusing to publish ${tag} from ${ref || "(unknown ref)"}; expected refs/heads/main or refs/tags/${tag}`);
  }
  const pages = JSON.parse(gh(["api", `repos/${repository}/releases?per_page=100`, "--paginate", "--slurp"]));
  const allReleases = pages.flat();
  let release = existingDraft(allReleases, tag);
  const unexpected = (release?.assets ?? []).filter(({ name }) => !files.includes(name));
  if (unexpected.length) {
    throw new Error(`draft contains assets outside this build; remove or reconcile them before retrying: ${unexpected.map(({ name }) => name).join(", ")}`);
  }
  if (!release) {
    // On `refs/heads/main`, the Git tag does not exist yet: setting `target_commitish` to the
    // immutable commit SHA keeps the release in Draft without publishing a tag, and GitHub creates
    // the tag atomically when a maintainer publishes the draft.
    const body = {
      tag_name: tag, name: tag, draft: true,
      prerelease: version.includes("-"), body: releaseNotes(version, { tag, repository, platforms: selectedPlatforms, includeServers }),
      ...(untaggedMain ? { target_commitish: sha } : {}),
    };
    release = JSON.parse(gh(["api", "--method", "POST", `repos/${repository}/releases`, "--input", "-"], JSON.stringify(body)));
  } else if (untaggedMain) {
    // Keep target_commitish pinned to this verified commit, and populate default download notes if
    // the maintainer created an empty draft manually (e.g. to upload locally signed macOS DMGs).
    const patch = {
      target_commitish: sha,
      ...(!release.body?.trim() ? { body: releaseNotes(version, { tag, repository, platforms: selectedPlatforms, includeServers }) } : {}),
    };
    release = JSON.parse(gh(["api", "--method", "PATCH", `repos/${repository}/releases/${release.id}`, "--input", "-"], JSON.stringify(patch)));
  }
  gh(["release", "upload", tag, ...files.map((name) => join(directory, name)), "--repo", repository, "--clobber"]);
  if (publish) {
    release = JSON.parse(gh(["api", "--method", "PATCH", `repos/${repository}/releases/${release.id}`, "--input", "-"], JSON.stringify({
      draft: false,
      prerelease: version.includes("-"),
      make_latest: channel === "stable" ? "true" : "false",
    })));
  }
  if (keepNightly > 0) {
    const nightlies = allReleases
      .filter((r) => r.id !== release.id && !r.draft && r.prerelease && /^v\d+\.\d+\.\d+-nightly\.\d+$/.test(r.tag_name))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    for (const stale of nightlies.slice(Math.max(0, keepNightly - 1))) {
      gh(["api", "--method", "DELETE", `repos/${repository}/releases/${stale.id}`]);
      try {
        gh(["api", "--method", "DELETE", `repos/${repository}/git/refs/tags/${encodeURIComponent(stale.tag_name)}`]);
      } catch {
        // Ignore missing tag if it was already removed.
      }
    }
  }
  console.log(`${publish ? "Nightly prerelease published" : "Draft release ready"}: ${release.html_url}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${publish ? "Nightly prerelease" : "Draft release"}: ${release.html_url}\n\nBuilt from ${sha}; uploaded ${files.length} files.\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
