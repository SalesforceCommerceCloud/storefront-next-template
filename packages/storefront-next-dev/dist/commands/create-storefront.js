import "../package.js";
import { t as logger } from "../logger.js";
import "../logger2.js";
import { t as generateEnvFile } from "../utils.js";
import { a as parseCommerceBackend, d as validateNoCycles, f as validateNoOverlappingKeys, i as getCompatibleExtensionKeys, l as resolveDependenciesForMultiple, m as getPinnedExtensions, n as trimExtensions, o as validateTemplateBackend, p as assertRequiredExtensions, r as DEFAULT_COMMERCE_BACKEND, t as trimCommerceBackend } from "../trim-extensions.js";
import "../format-with-project-biome.js";
import "../schema-utils.js";
import "../generate-custom-clients.js";
import "../constants.js";
import "../aggregate-extension-locales.js";
import { t as prepareForLocalDev } from "../local-dev-setup.js";
import { Command, Flags } from "@oclif/core";
import { execFileSync, execSync } from "child_process";
import path from "path";
import fs from "fs-extra";
import prompts from "prompts";
import { parseEnv } from "node:util";
import { isExtensionEnabled } from "@salesforce/storefront-next-runtime/extensions";

//#region src/create-storefront.ts
const DEFAULT_STOREFRONT = "sfcc-storefront";
/**
* Available storefront verticals, keyed by the value accepted by the `--vertical` flag.
* `label` is the human-facing choice shown in the interactive prompt; `url` is the
* published template repository cloned for that vertical. Extend this map to surface a
* new vertical in both the prompt and the flag.
*/
const VERTICALS = {
	fashion: {
		label: "Salesforce B2C Commerce Retail Storefront (Fashion)",
		url: "https://github.com/SalesforceCommerceCloud/storefront-next-template"
	},
	cosmetic: {
		label: "Salesforce B2C Commerce Beauty Storefront (Cosmetic)",
		url: "https://github.com/SalesforceCommerceCloud/storefront-next-beauty"
	},
	foundations: {
		label: "Salesforce B2C Commerce Foundations Storefront (Foundations)",
		url: "https://github.com/SalesforceCommerceCloud/storefront-next-foundations"
	},
	footwear: {
		label: "Salesforce B2C Commerce Footwear Storefront (Footwear)",
		url: "https://github.com/SalesforceCommerceCloud/storefront-next-footwear"
	},
	furniture: {
		label: "Salesforce B2C Commerce Furniture Storefront (Furniture)",
		url: "https://github.com/SalesforceCommerceCloud/storefront-next-furniture"
	},
	luxury: {
		label: "Salesforce B2C Commerce Luxury Storefront (Luxury)",
		url: "https://github.com/SalesforceCommerceCloud/storefront-next-luxury"
	},
	grocery: {
		label: "Salesforce B2C Commerce Grocery Storefront (Grocery)",
		url: "https://github.com/SalesforceCommerceCloud/storefront-next-grocery"
	}
};
const DEFAULT_VERTICAL = "fashion";
const isLocalPath = (template) => template.startsWith("file://") || path.isAbsolute(template) || template.startsWith("./") || template.startsWith("../") || template.startsWith(`.${path.sep}`) || template.startsWith(`..${path.sep}`);
const createStorefront = async (options = {}) => {
	try {
		execSync("git --version", { stdio: "ignore" });
	} catch (e) {
		logger.error(`❌ git is not installed or found in your PATH. Install git before running this command: ${String(e)}`);
		process.exit(1);
	}
	let storefront = options.name;
	if (!storefront) storefront = (await prompts({
		type: "text",
		name: "storefront",
		message: "🏪 What would you like to name your storefront?\n",
		initial: DEFAULT_STOREFRONT
	})).storefront;
	if (!storefront) {
		logger.error("Storefront name is required.");
		process.exit(1);
	}
	logger.info("\n");
	const outputPath = options.outputDir ? path.join(options.outputDir, storefront) : storefront;
	let commerceBackend = options.commerceBackend;
	if (commerceBackend === void 0) if (options.defaults) commerceBackend = DEFAULT_COMMERCE_BACKEND;
	else commerceBackend = parseCommerceBackend((await prompts({
		type: "select",
		name: "commerceBackend",
		message: "Which commerce backend will this storefront use?",
		initial: 0,
		choices: [{
			title: "Salesforce B2C Commerce (default)",
			value: "b2c"
		}, {
			title: "Salesforce B2B Commerce",
			value: "b2b"
		}]
	})).commerceBackend);
	commerceBackend = parseCommerceBackend(commerceBackend);
	if (commerceBackend === "b2b" && options.vertical && !options.template) throw new Error("Published vertical templates currently support B2C only. Provide a compatible B2B --template.");
	let template = options.template;
	if (!template && commerceBackend === "b2b") {
		if (options.defaults) throw new Error("B2B generation requires a compatible --template URL or local path.");
		template = (await prompts({
			type: "text",
			name: "template",
			message: "What is the URL or local path of your B2B-compatible template?"
		})).template;
		if (!template) throw new Error("A B2B-compatible template is required.");
	} else if (!template && options.vertical) {
		const vertical = VERTICALS[options.vertical];
		if (!vertical) {
			logger.error(`Unknown vertical "${options.vertical}". Available verticals: ${Object.keys(VERTICALS).join(", ")}.`);
			process.exit(1);
		}
		template = vertical.url;
	} else if (!template && options.defaults) template = VERTICALS[DEFAULT_VERTICAL].url;
	if (!template) {
		template = (await prompts({
			type: "select",
			name: "template",
			message: "📄 Which template would you like to use for your storefront?\n",
			choices: [...Object.values(VERTICALS).map((vertical) => ({
				title: vertical.label,
				value: vertical.url
			})), {
				title: "A different template (I will provide the Github URL)",
				value: "custom"
			}]
		})).template;
		logger.info("\n");
		if (template === "custom") {
			const { githubUrl } = await prompts({
				type: "text",
				name: "githubUrl",
				message: "🌐 What is the Github URL for your template?\n"
			});
			if (!githubUrl) {
				logger.error("Github URL is required.");
				process.exit(1);
			}
			template = githubUrl;
		}
	}
	if (!template) {
		logger.error("Template is required.");
		process.exit(1);
	}
	if (options.templateBranch !== void 0 && options.templateBranch.trim() === "") {
		logger.error("--template-branch cannot be empty.");
		process.exit(1);
	}
	if (isLocalPath(template)) {
		const resolvedPath = path.resolve(template.replace("file://", ""));
		if (fs.existsSync(path.join(resolvedPath, ".git"))) {
			const cloneArgs = [
				"clone",
				"--depth",
				"1"
			];
			if (options.templateBranch) cloneArgs.push("--branch", options.templateBranch);
			cloneArgs.push(resolvedPath, outputPath);
			execFileSync("git", cloneArgs);
		} else fs.copySync(resolvedPath, outputPath, { filter: (src) => {
			const rel = path.relative(resolvedPath, src);
			return rel !== "node_modules" && !rel.startsWith(`node_modules${path.sep}`) && rel !== ".git" && !rel.startsWith(`.git${path.sep}`);
		} });
	} else {
		const cloneArgs = [
			"clone",
			"--depth",
			"1"
		];
		if (options.templateBranch) cloneArgs.push("--branch", options.templateBranch);
		cloneArgs.push(template, outputPath);
		execFileSync("git", cloneArgs);
	}
	const gitDir = path.join(outputPath, ".git");
	if (fs.existsSync(gitDir)) fs.rmSync(gitDir, {
		recursive: true,
		force: true
	});
	let templateRelease;
	let generatedPackage;
	const generatedPkgPath = path.join(outputPath, "package.json");
	if (fs.existsSync(generatedPkgPath)) try {
		generatedPackage = JSON.parse(fs.readFileSync(generatedPkgPath, "utf8"));
		templateRelease = generatedPackage?.storefrontNext?.templateRelease;
	} catch {}
	if (!templateRelease) logger.warn("This template is missing its \"storefrontNext\" origin metadata in package.json. You can still build and run it, but it won’t record which template release it came from.");
	if (commerceBackend === "b2b" && !generatedPackage) throw new Error("B2B generation requires template backend metadata in package.json.");
	validateTemplateBackend(generatedPackage?.storefrontNext ?? {}, commerceBackend);
	trimCommerceBackend(outputPath, commerceBackend);
	const workspaceYamlPath = path.join(outputPath, "pnpm-workspace.yaml");
	if (!fs.existsSync(workspaceYamlPath)) logger.warn(`Template is missing pnpm-workspace.yaml at ${workspaceYamlPath}. The generated project may not work correctly without a workspace configuration.`);
	if (isLocalPath(template) || options.localPackagesDir) {
		const templatePath = template.replace("file://", "");
		await prepareForLocalDev({
			projectDirectory: outputPath,
			sourcePackagesDir: options.localPackagesDir || path.dirname(templatePath),
			defaults: options.defaults
		});
	}
	logger.info("\n");
	if (fs.existsSync(path.join(outputPath, "src", "extensions", "config.json"))) {
		const extensionConfigText = fs.readFileSync(path.join(outputPath, "src", "extensions", "config.json"), "utf8");
		const extensionConfig = JSON.parse(extensionConfigText);
		if (extensionConfig.extensions) {
			try {
				validateNoCycles(extensionConfig);
				validateNoOverlappingKeys(extensionConfig);
			} catch (e) {
				logger.error(`Extension configuration error: ${e.message}`);
				process.exit(1);
				return;
			}
			const compatibleExtensions = getCompatibleExtensionKeys(extensionConfig, commerceBackend);
			const pinnedExtensions = getPinnedExtensions(extensionConfig.required).filter((ext) => compatibleExtensions.includes(ext));
			let selectedExtensions;
			if (compatibleExtensions.length === 0) {
				selectedExtensions = [];
				logger.info(`No optional extensions are available for ${commerceBackend.toUpperCase()}; skipping selection.`);
			} else if (options.defaults) selectedExtensions = compatibleExtensions.filter((ext) => isExtensionEnabled(extensionConfig.extensions[ext]) || pinnedExtensions.includes(ext));
			else {
				({selectedExtensions} = await prompts({
					type: "multiselect",
					name: "selectedExtensions",
					message: "🔌 Which extension would you like to enable? (Use arrow keys to select, space to toggle, and enter to confirm.)\n",
					choices: compatibleExtensions.map((extension) => ({
						title: `${extensionConfig.extensions[extension].name} - ${extensionConfig.extensions[extension].description}`,
						value: extension,
						selected: isExtensionEnabled(extensionConfig.extensions[extension]) || pinnedExtensions.includes(extension)
					})),
					instructions: false,
					min: typeof extensionConfig.required === "number" ? extensionConfig.required : void 0
				}));
				const deselected = pinnedExtensions.filter((ext) => !selectedExtensions.includes(ext));
				for (const ext of deselected) logger.warn(`${extensionConfig.extensions[ext].name} is required and has been automatically added.`);
				selectedExtensions = [...selectedExtensions, ...deselected];
			}
			if (!Array.isArray(selectedExtensions)) throw new Error("Extension selection was cancelled.");
			if (selectedExtensions.some((extension) => !compatibleExtensions.includes(extension))) throw new Error(`An extension selection is not compatible with ${commerceBackend.toUpperCase()}.`);
			const resolvedExtensions = resolveDependenciesForMultiple(selectedExtensions, extensionConfig);
			try {
				assertRequiredExtensions(resolvedExtensions, extensionConfig.required);
			} catch (e) {
				logger.error(`Extension configuration error: ${e.message}`);
				process.exit(1);
				return;
			}
			const selectedSet = new Set(selectedExtensions);
			const autoAdded = resolvedExtensions.filter((ext) => !selectedSet.has(ext));
			if (autoAdded.length > 0) for (const addedExt of autoAdded) {
				const dependentExts = selectedExtensions.filter((selected) => {
					return (extensionConfig.extensions[selected]?.dependencies || []).includes(addedExt) || resolvedExtensions.indexOf(addedExt) < resolvedExtensions.indexOf(selected);
				});
				if (dependentExts.length > 0) {
					const addedName = extensionConfig.extensions[addedExt]?.name || addedExt;
					const dependentNames = dependentExts.map((ext) => extensionConfig.extensions[ext]?.name || ext).join(", ");
					logger.warn(`${dependentNames} requires ${addedName}. ${addedName} has been automatically added.`);
				}
			}
			await trimExtensions(outputPath, Object.fromEntries(resolvedExtensions.map((ext) => [ext, true])), {
				extensions: extensionConfig.extensions,
				required: extensionConfig.required
			});
		}
	}
	const configMetaPath = fs.existsSync(path.join(outputPath, "config-meta.json")) ? path.join(outputPath, "config-meta.json") : path.join(outputPath, "src", "config", "config-meta.json");
	const configMeta = JSON.parse(fs.readFileSync(configMetaPath, "utf8"));
	const envDefaultPath = path.join(outputPath, ".env.default");
	let envDefaultValues = {};
	if (fs.existsSync(envDefaultPath)) envDefaultValues = parseEnv(fs.readFileSync(envDefaultPath, "utf8"));
	logger.info("\n⚙️ We will now configure your storefront before it will be ready to run.\n");
	const configOverrides = {};
	for (const config of configMeta.configs) if (options.defaults) configOverrides[config.key] = envDefaultValues[config.key] ?? "";
	else {
		const answer = await prompts({
			type: "text",
			name: config.key,
			message: `What is the value for ${config.name}? (default: ${envDefaultValues[config.key] ?? ""})\n`,
			initial: envDefaultValues[config.key] ?? ""
		});
		configOverrides[config.key] = answer[config.key];
	}
	generateEnvFile(outputPath, configOverrides);
	if (generatedPackage) {
		const configuredPackage = JSON.parse(fs.readFileSync(generatedPkgPath, "utf8"));
		configuredPackage.storefrontNext = {
			...configuredPackage.storefrontNext,
			commerceBackend
		};
		fs.writeFileSync(generatedPkgPath, `${JSON.stringify(configuredPackage, null, 4)}\n`);
	}
	const BANNER = `
    ╔══════════════════════════════════════════════════════════════════╗
    ║                       CONGRATULATIONS                            ║
    ╚══════════════════════════════════════════════════════════════════╝

        🎉 Congratulations! Your storefront is ready to use! 🎉${templateRelease ? `\n        📦 Generated from template release: ${templateRelease}` : ""}
        What's next:
        - Navigate to the storefront directory: cd ${outputPath}
        - Install dependencies: pnpm install
        - Build the storefront: pnpm run build
        - Run the development server: pnpm run dev
    `;
	logger.info(BANNER);
};

//#endregion
//#region src/commands/create-storefront.ts
/**
* Create storefront command - creates a new storefront project from template.
*/
var CreateStorefront = class CreateStorefront extends Command {
	static description = "Create a storefront project";
	static examples = [
		"<%= config.bin %> <%= command.id %>",
		"<%= config.bin %> <%= command.id %> -n my-storefront -V cosmetic",
		"<%= config.bin %> <%= command.id %> -n my-storefront -t https://github.com/org/template -b release-0.2.x",
		"<%= config.bin %> <%= command.id %> -n my-storefront -t /path/to/local/template",
		"<%= config.bin %> <%= command.id %> -l /path/to/monorepo/packages",
		"<%= config.bin %> <%= command.id %> -n my-b2b-store --commerce-backend b2b -t /path/to/b2b-template"
	];
	static flags = {
		name: Flags.string({
			char: "n",
			description: "Storefront project name"
		}),
		template: Flags.string({
			char: "t",
			description: "Template repository to use for the storefront (GitHub URL or local path)"
		}),
		vertical: Flags.string({
			char: "V",
			description: "Vertical template to generate from. Selects the matching published template repository. Ignored if --template is provided.",
			options: [
				"fashion",
				"cosmetic",
				"foundations",
				"footwear",
				"furniture",
				"luxury",
				"grocery"
			]
		}),
		"commerce-backend": Flags.string({
			description: "Commerce backend (single choice). Defaults to B2C; B2B requires a compatible --template.",
			options: ["b2c", "b2b"]
		}),
		"template-branch": Flags.string({
			char: "b",
			description: "Branch or tag to clone from the template repository"
		}),
		"local-packages-dir": Flags.string({
			char: "l",
			description: "Local monorepo packages directory for file:// templates (pre-fills dependency paths)"
		}),
		defaults: Flags.boolean({
			char: "d",
			description: "Accept all defaults without prompting (for CI/automation)",
			default: false
		}),
		"output-dir": Flags.string({
			char: "o",
			description: "Directory where the storefront project will be created"
		})
	};
	async run() {
		const { flags } = await this.parse(CreateStorefront);
		await createStorefront({
			name: flags.name,
			template: flags.template,
			vertical: flags.vertical,
			commerceBackend: flags["commerce-backend"],
			templateBranch: flags["template-branch"],
			localPackagesDir: flags["local-packages-dir"],
			defaults: flags.defaults,
			outputDir: flags["output-dir"]
		});
	}
};

//#endregion
export { CreateStorefront as default };