//#region src/graphql/schema-diff.ts
/** The accepted schema is not a valid schema: it does not parse, or it parses but fails SDL validation. */
var ContractSchemaError = class extends Error {
	constructor(cause) {
		super(cause.message, { cause });
		this.name = "ContractSchemaError";
	}
};
/** Whether `error` is Node saying that `@graphql-inspector/core` itself, not one of its dependencies, is not installed. */
function isInspectorMissing(error) {
	const { code, message } = error;
	return code === "ERR_MODULE_NOT_FOUND" && /Cannot find package '@graphql-inspector\/core'/.test(String(message));
}
/**
* Whether the optional `@graphql-inspector/core` is installed; without it the schema contract is not checked.
* @param load - Imports the package; replaced in tests.
* @throws {Error} When the package is installed but cannot be loaded, so a broken install does not switch the check off.
*/
async function hasInspector(load = () => import("@graphql-inspector/core")) {
	try {
		await load();
		return true;
	} catch (error) {
		if (isInspectorMissing(error)) return false;
		throw error;
	}
}
/**
* Every difference between two SDL texts, with the removal of an already deprecated field, enum value or input field
* reported as `DANGEROUS`. The inspector's rule for that also downgrades every removed type, which is why a removed type
* is reported as `BREAKING` here: a client can still select it, for example in a fragment on an interface member.
*/
async function diffSdl(contractSdl, nextSdl) {
	const [{ diff, DiffRule }, { buildSchema }] = await Promise.all([import("@graphql-inspector/core"), import("graphql")]);
	let contract;
	try {
		contract = buildSchema(contractSdl);
	} catch (error) {
		throw new ContractSchemaError(error);
	}
	return (await diff(contract, buildSchema(nextSdl), [DiffRule.suppressRemovalOfDeprecatedField])).map((change) => ({
		type: String(change.type),
		level: change.type === "TYPE_REMOVED" ? "BREAKING" : change.criticality.level,
		path: change.path ?? "",
		message: change.message
	}));
}

//#endregion
export { hasInspector as n, diffSdl as t };