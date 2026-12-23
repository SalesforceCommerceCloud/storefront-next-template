import { t as logger } from "./logger.js";
import { _ as copyExtensionFilesFromSource, a as parseCommerceBackend, b as isInside, c as resolveDependencies, f as validateNoOverlappingKeys, g as assertExtensionFilesInstallable, h as isUninstallScript, i as getCompatibleExtensionKeys, m as getPinnedExtensions, n as trimExtensions, p as assertRequiredExtensions, r as DEFAULT_COMMERCE_BACKEND, s as getMissingDependencies, t as trimCommerceBackend, u as resolveDependentsForMultiple, v as hoistExtensionFiles, x as resolveExtensionFolder, y as assertDestinationInsideProject } from "./trim-extensions.js";
import { execFileSync } from "child_process";
import os from "os";
import path from "path";
import fs from "fs-extra";
import prompts from "prompts";
import { isExtensionEnabled } from "@salesforce/storefront-next-runtime/extensions";
import { z } from "zod";

//#region src/extensibility/manage-extensions.ts
const EXTENSIONS_DIR = ["src", "extensions"];
const CONFIG_PATH = [...EXTENSIONS_DIR, "config.json"];
const EXTENSION_FOLDERS = [
	"components",
	"locales",
	"hooks",
	"routes"
];
const consoleLog = (message, type) => {
	switch (type) {
		case "error":
			logger.error(`❌ ${message}`);
			break;
		case "success":
			logger.info(`✅ ${message}`);
			break;
		default:
			logger.info(message);
			break;
	}
};
/**
* Get the path to the extension config file
*/
const getExtensionConfigPath = (projectDirectory) => {
	return path.join(projectDirectory, ...CONFIG_PATH);
};
/**
* Check if the project directory contains the extensions directory and config.json file
*/
const getExtensionConfig = (projectDirectory) => {
	const extensionConfigPath = getExtensionConfigPath(projectDirectory);
	if (!fs.existsSync(extensionConfigPath)) {
		consoleLog(`Extension config file not found: ${extensionConfigPath}. Are you running this command in the correct project directory?`, "error");
		process.exit(1);
	}
	return JSON.parse(fs.readFileSync(extensionConfigPath, "utf8")).extensions;
};
/**
* Read what the registry requires (a minimum number of extensions, or the keys of extensions that must stay), if it
* declares anything.
*/
const getRequired = (projectDirectory) => {
	return JSON.parse(fs.readFileSync(getExtensionConfigPath(projectDirectory), "utf8")).required;
};
/**
* Write the extensions to config.json while keeping the registry's other top-level fields
* (such as `required`).
*/
const writeExtensionConfig = (projectDirectory, extensionConfig) => {
	const configPath = getExtensionConfigPath(projectDirectory);
	const registry = JSON.parse(fs.readFileSync(configPath, "utf8"));
	fs.writeFileSync(configPath, JSON.stringify({
		...registry,
		extensions: extensionConfig
	}, null, 4));
};
/**
* Common function to get the extension selection from the user
* @param type 'multiselect' | 'select'
* @param extensionConfig Record<string, ExtensionMeta>
* @param message string
* @param installedExtensions string[]
* @param excludeExtensions string[] extensions to exclude from the list, so we can filter out extensions that are already installed
* @returns string[]
*/
const getExtensionSelection = async (type, extensionConfig, message, installedExtensions, excludeExtensions = []) => {
	consoleLog("\n", "info");
	const { selectedExtensions } = await prompts({
		type,
		name: "selectedExtensions",
		message,
		choices: installedExtensions.filter((extensionKey) => !excludeExtensions.includes(extensionKey)).map((extensionKey) => ({
			title: `${extensionConfig[extensionKey].name} - ${extensionConfig[extensionKey].description}`,
			value: extensionKey
		})),
		instructions: false
	});
	return type === "multiselect" ? selectedExtensions : [selectedExtensions];
};
/**
* Handle the uninstallation of extensions
* @param extensionConfig Record<string, ExtensionMeta>
* @param options {
projectDirectory: string;
extensions?: string[];
}
* @returns void
*/
const handleUninstall = async (extensionConfig, options) => {
	let installedExtensions = Object.keys(extensionConfig);
	if (installedExtensions.length === 0) {
		consoleLog("\n You have not installed any extensions yet.", "error");
		return;
	}
	const required = getRequired(options.projectDirectory);
	const pinnedExtensions = getPinnedExtensions(required);
	if (!options.extensions && installedExtensions.every((key) => pinnedExtensions.includes(key))) {
		consoleLog("\n Every installed extension is required and cannot be removed.", "error");
		return;
	}
	const selectedExtensions = options.extensions ? options.extensions : await getExtensionSelection("multiselect", extensionConfig, "🔌 Which extensions would you like to uninstall?", installedExtensions, pinnedExtensions);
	if (selectedExtensions == null || selectedExtensions.length === 0) {
		consoleLog("\n Please select at least one extension to uninstall.", "error");
		return;
	}
	const allToUninstall = resolveDependentsForMultiple(selectedExtensions, { extensions: extensionConfig });
	const installedSet = new Set(installedExtensions);
	const extensionsToUninstall = allToUninstall.filter((key) => installedSet.has(key));
	const selectedSet = new Set(selectedExtensions);
	const additionalDependents = extensionsToUninstall.filter((key) => !selectedSet.has(key));
	const extensionsToUninstallSet = new Set(extensionsToUninstall);
	installedExtensions = installedExtensions.filter((ext) => !extensionsToUninstallSet.has(ext));
	try {
		assertRequiredExtensions(installedExtensions.filter((key) => isExtensionEnabled(extensionConfig[key])), required);
	} catch (e) {
		consoleLog(`\n ${e.message}`, "error");
		return;
	}
	if (additionalDependents.length > 0) {
		consoleLog("\n", "info");
		consoleLog(`Uninstalling the selected extension(s) will also uninstall the following dependent extensions:`, "info");
		additionalDependents.forEach((depKey) => {
			const depExtension = extensionConfig[depKey];
			const dependsOn = selectedExtensions.find((selKey) => {
				return extensionConfig[selKey] && extensionConfig[depKey]?.dependencies?.includes(selKey);
			});
			const dependsOnName = dependsOn ? extensionConfig[dependsOn]?.name : "selected extension";
			consoleLog(` • ${depExtension?.name || depKey} (depends on ${dependsOnName})`, "info");
		});
		consoleLog("\n", "info");
		if (!options.yes) {
			const { confirmUninstall } = await prompts({
				type: "confirm",
				name: "confirmUninstall",
				message: `Uninstall all ${extensionsToUninstall.length} extensions?`,
				initial: true
			});
			if (!confirmUninstall) {
				consoleLog("Uninstallation aborted.", "info");
				return;
			}
		}
	}
	await trimExtensions(options.projectDirectory, Object.fromEntries(installedExtensions.map((ext) => [ext, true])), {
		extensions: extensionConfig,
		required
	}, {
		strict: Boolean(options.strict),
		preserveEnabled: true
	});
	consoleLog(" Extensions uninstalled.", "success");
};
/**
* The extension folder as a copy operation from the source project into the project. The `folder` comes from the
* source project's registry and is stored in the project's registry, where `extensions remove` deletes it again, so one
* that leaves `src/extensions` is refused, lexically or through a symlink in the source.
*/
const resolveFolders = (extension, sourceDirectory, projectDirectory) => {
	if (!extension.folder) return void 0;
	const sourceRoot = path.join(sourceDirectory, ...EXTENSIONS_DIR);
	const destination = resolveExtensionFolder(path.join(projectDirectory, ...EXTENSIONS_DIR), extension.folder);
	const source = path.join(sourceRoot, extension.folder);
	if (fs.existsSync(source) && !isInside(fs.realpathSync(sourceRoot), fs.realpathSync(source))) throw new Error(`Extension folder "${extension.folder}" resolves outside the extensions directory`);
	return {
		source,
		destination
	};
};
/** Refuse an instruction file whose destination would land outside the project, through a symlink. */
const assertInstructionDestination = (projectDirectory, destination, file) => assertDestinationInsideProject(projectDirectory, destination, `Instruction file "${file}" would be written outside the project directory`, fs);
/**
* The install and uninstall instruction files the extension names, as copy operations from the source project into the
* project: the agent reads the install instructions from there, and `extensions remove` runs the uninstall script from
* there. Paths come from the source project's registry, so one that leaves the source or the project root, lexically or
* through a symlink, is refused. An uninstall script the source does not contain is refused, because the extension
* could not be removed again; any other missing file is skipped.
*/
const resolveInstructionFiles = (extension, sourceDirectory, projectDirectory) => {
	const files = [];
	for (const file of [extension.installationInstructions, extension.uninstallationInstructions]) {
		if (!file) continue;
		const source = path.resolve(sourceDirectory, file);
		const destination = path.resolve(projectDirectory, file);
		if (!isInside(sourceDirectory, source) || !isInside(projectDirectory, destination)) throw new Error(`Instruction file "${file}" is outside the project directory`);
		if (!fs.existsSync(source)) {
			if (isUninstallScript(file)) throw new Error(`Uninstall script "${file}" is missing from the extension`);
			continue;
		}
		const real = fs.realpathSync(source);
		if (!isInside(fs.realpathSync(sourceDirectory), real)) throw new Error(`Instruction file "${file}" resolves outside the project directory`);
		assertInstructionDestination(projectDirectory, destination, file);
		files.push({
			file,
			source: real,
			destination
		});
	}
	return files;
};
/**
* Install a single extension (internal helper)
* @returns true if installation succeeded, false otherwise
*/
const installSingleExtension = (extensionKey, srcExtensionConfig, extensionConfig, tmpDir, projectDirectory) => {
	const extension = srcExtensionConfig[extensionKey];
	const startTime = Date.now();
	let instructionFiles;
	let folders;
	try {
		assertExtensionFilesInstallable(tmpDir, projectDirectory, extension);
		folders = resolveFolders(extension, tmpDir, projectDirectory);
		instructionFiles = resolveInstructionFiles(extension, tmpDir, projectDirectory);
	} catch (e) {
		consoleLog(`Error installing ${extension.name}. ${e.message}`, "error");
		return false;
	}
	if (folders) fs.copySync(folders.source, folders.destination);
	try {
		for (const { file, source, destination } of instructionFiles) {
			assertInstructionDestination(projectDirectory, destination, file);
			fs.copySync(source, destination, { overwrite: false });
		}
	} catch (e) {
		consoleLog(`Error installing ${extension.name}. ${e.message}`, "error");
		return false;
	}
	if (extension.installationInstructions) {
		logger.info(`⏳ Installing ${extension.name}, this will take a few minutes...`);
		try {
			execFileSync("cursor-agent", [
				"-p",
				"--force",
				`Execute the steps specified in the installation instructions file: ${extension.installationInstructions}`,
				"--output-format",
				"text"
			], {
				cwd: projectDirectory,
				stdio: "inherit"
			});
		} catch (e) {
			consoleLog(`Error installing ${extension.name}. ${e.message}`, "error");
			return false;
		}
	}
	try {
		copyExtensionFilesFromSource(tmpDir, projectDirectory, extension);
		hoistExtensionFiles(projectDirectory, extension);
	} catch (e) {
		consoleLog(`Error installing ${extension.name}. ${e.message}`, "error");
		return false;
	}
	extensionConfig[extensionKey] = {
		...extension,
		enabled: true
	};
	writeExtensionConfig(projectDirectory, extensionConfig);
	consoleLog(`${extension.name} was installed successfully. (${Date.now() - startTime}ms)`, "success");
	return true;
};
/**
* Handle the installation of extensions
* @param extensionConfig
* @param options {
sourceGithubUrl?: string;
projectDirectory: string;
extensions?: string[];
}
* @returns
*/
const handleInstall = async (extensionConfig, options) => {
	const { sourceGitUrl } = await prompts({
		type: "text",
		name: "sourceGitUrl",
		message: "🌐 What is the Git URL for the extensions project?",
		initial: options.sourceGitUrl
	});
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `sfnext-extensions-${Date.now()}`));
	execFileSync("git", [
		"clone",
		"--",
		sourceGitUrl,
		tmpDir
	]);
	const srcExtensionConfig = getExtensionConfig(tmpDir);
	if (srcExtensionConfig == null || Object.keys(srcExtensionConfig).length === 0) {
		consoleLog(`No extensions found in the source project, please check ${path.join(...CONFIG_PATH)} exists in ${sourceGitUrl} and contains at least one extension.`, "error");
		return;
	}
	const packagePath = path.join(options.projectDirectory, "package.json");
	const backend = parseCommerceBackend((fs.existsSync(packagePath) ? JSON.parse(fs.readFileSync(packagePath, "utf8")) : {}).storefrontNext?.commerceBackend ?? DEFAULT_COMMERCE_BACKEND);
	const compatible = getCompatibleExtensionKeys({ extensions: srcExtensionConfig }, backend);
	if (compatible.length === 0) {
		consoleLog(`No source extensions support ${backend.toUpperCase()}.`, "info");
		fs.rmSync(tmpDir, {
			recursive: true,
			force: true
		});
		return;
	}
	const selectedExtensions = options.extensions ? options.extensions : await getExtensionSelection("select", srcExtensionConfig, "🔌 Which extension would you like to install?", compatible, Object.keys(extensionConfig));
	if (selectedExtensions == null || selectedExtensions.length !== 1 || selectedExtensions[0] == null) {
		consoleLog("Please select exactly one extension to install.", "error");
		return;
	}
	const extensionKey = selectedExtensions[0];
	if (!compatible.includes(extensionKey)) {
		consoleLog(`Extension "${extensionKey}" does not support ${backend.toUpperCase()} or has incompatible dependencies.`, "error");
		fs.rmSync(tmpDir, {
			recursive: true,
			force: true
		});
		return;
	}
	const extension = srcExtensionConfig[extensionKey];
	if (Object.values(srcExtensionConfig).some((ext) => ext.installationInstructions)) try {
		execFileSync("cursor-agent", ["-v"], { stdio: "ignore" });
	} catch (e) {
		consoleLog("This extension contains LLM instructions, please install cursor cli and try again. (https://cursor.com/docs/cli/overview)", "error");
		return;
	}
	const srcConfig = { extensions: srcExtensionConfig };
	const installedExtensions = Object.keys(extensionConfig);
	const disabledDependency = resolveDependencies(extensionKey, srcConfig).find((key) => key !== extensionKey && extensionConfig[key] != null && !isExtensionEnabled(extensionConfig[key]));
	if (disabledDependency) {
		consoleLog(`${extension.name} needs ${srcExtensionConfig[disabledDependency]?.name ?? disabledDependency}, which is installed but disabled. Set "enabled": true for ${disabledDependency} in ${path.join(...CONFIG_PATH)} and try again.`, "error");
		return;
	}
	const missingDeps = getMissingDependencies(extensionKey, installedExtensions, srcConfig);
	const dependenciesToInstall = missingDeps.slice(0, -1);
	let hasError = false;
	try {
		if (dependenciesToInstall.length > 0) {
			consoleLog("\n", "info");
			consoleLog(`Installing ${extension.name} requires the following dependencies:`, "info");
			dependenciesToInstall.forEach((depKey) => {
				const depExtension = srcExtensionConfig[depKey];
				consoleLog(` • ${depExtension?.name || depKey} (not installed)`, "info");
			});
			consoleLog("\n", "info");
			const estimatedMinutes = missingDeps.length * 5;
			const { confirmInstall } = await prompts({
				type: "confirm",
				name: "confirmInstall",
				message: `Install all ${missingDeps.length} extensions? (~${estimatedMinutes} minutes total)`,
				initial: true
			});
			if (!confirmInstall) {
				consoleLog("Installation aborted.", "info");
				return;
			}
		}
		for (const depKey of missingDeps) if (!installSingleExtension(depKey, srcExtensionConfig, extensionConfig, tmpDir, options.projectDirectory)) hasError = true;
		trimCommerceBackend(options.projectDirectory, backend);
	} finally {
		fs.rmSync(tmpDir, {
			recursive: true,
			force: true
		});
	}
	const originalFiles = fs.readdirSync(path.join(options.projectDirectory, "src"), { recursive: true }).filter((file) => file.toString().endsWith(".original"));
	if (originalFiles.length > 0) {
		consoleLog("\n📄 The following files were modified. The original files are still available in the same location with the \".original\" extension:", "info");
		originalFiles.forEach((file) => {
			consoleLog(`- ${file.toString().replace(".original", "")}`, "info");
		});
	}
	if (!hasError) consoleLog("\n🚀 Installation completed successfully.", "info");
};
const manageExtensions = async (options) => {
	if (options.install && options.uninstall) {
		consoleLog("Please select either install or uninstall, not both.", "error");
		return;
	}
	let operation = options.install ? "install" : options.uninstall ? "uninstall" : void 0;
	const extensionConfig = getExtensionConfig(options.projectDirectory);
	if (operation == null) operation = (await prompts({
		type: "select",
		name: "operation",
		message: "🤔 What would you like to do?",
		choices: [{
			title: "Install extensions",
			value: "install"
		}, {
			title: "Uninstall extensions",
			value: "uninstall"
		}]
	})).operation;
	if (operation === "uninstall") await handleUninstall(extensionConfig, options);
	else await handleInstall(extensionConfig, options);
};
const getExtensionMarker = (val) => {
	return `SFDC_EXT_${val.toUpperCase().replaceAll(" ", "_").replaceAll("-", "_")}`;
};
const getExtensionFolderName = (val) => {
	return val.toLowerCase().replaceAll(" ", "-").trim();
};
const getExtensionNameSchema = (projectDirectory, extensionConfig) => {
	return z.object({ name: z.string().regex(/^[a-zA-Z0-9 _-]+$/, { message: "Extension name can only contain alphanumeric characters, spaces, dashes, or underscores" }) }).superRefine((data, ctx) => {
		if (extensionConfig[getExtensionMarker(data.name)]) ctx.addIssue({
			code: z.ZodIssueCode.custom,
			message: `Extension "${data.name}" already exists`
		});
		if (fs.existsSync(path.join(projectDirectory, ...EXTENSIONS_DIR, getExtensionFolderName(data.name)))) ctx.addIssue({
			code: z.ZodIssueCode.custom,
			message: `Extension directory ${getExtensionFolderName(data.name)} already exists`
		});
	});
};
const listExtensions = (options) => {
	const extensionConfig = getExtensionConfig(options.projectDirectory);
	consoleLog("The following extensions are installed:", "info");
	Object.keys(extensionConfig).forEach((key) => {
		consoleLog(`- ${extensionConfig[key].name}: ${extensionConfig[key].description}`, "info");
	});
};
const createExtension = async (options) => {
	const { projectDirectory, name, description } = options;
	const extensionConfig = getExtensionConfig(projectDirectory);
	let extensionName = name;
	let extensionDescription = description;
	if (extensionName == null || extensionName.trim() === "") extensionName = (await prompts({
		type: "text",
		name: "extensionName",
		message: "What would you like to name the extension? (e.g., \"My Extension\")"
	})).extensionName;
	const result = getExtensionNameSchema(projectDirectory, extensionConfig).safeParse({ name: extensionName });
	if (!result.success) {
		const firstIssueMessage = result.error.issues?.[0]?.message;
		consoleLog(firstIssueMessage, "error");
		return;
	}
	if (extensionDescription == null || extensionDescription.trim() === "") extensionDescription = (await prompts({
		type: "text",
		name: "extensionDescription",
		message: "How would you describe the extension?"
	})).extensionDescription;
	const folderName = getExtensionFolderName(extensionName);
	const marker = getExtensionMarker(extensionName);
	const extension = {
		name: extensionName,
		description: extensionDescription,
		installationInstructions: "",
		uninstallationInstructions: "",
		folder: folderName,
		dependencies: []
	};
	try {
		validateNoOverlappingKeys({ extensions: {
			...extensionConfig,
			[marker]: extension
		} });
	} catch (e) {
		consoleLog(`\n ${e.message}`, "error");
		return;
	}
	const extensionFolderPath = path.join(projectDirectory, ...EXTENSIONS_DIR, folderName);
	fs.mkdirSync(extensionFolderPath, { recursive: true });
	EXTENSION_FOLDERS.forEach((folder) => {
		fs.mkdirSync(path.join(extensionFolderPath, folder), { recursive: true });
	});
	fs.writeFileSync(path.join(extensionFolderPath, "README.md"), `# ${extensionName}\n\n${extensionDescription}`);
	extensionConfig[marker] = extension;
	writeExtensionConfig(projectDirectory, extensionConfig);
	consoleLog(`Extension "${extensionName}" scaffolding was created successfully.`, "success");
};

//#endregion
export { listExtensions as n, manageExtensions as r, createExtension as t };