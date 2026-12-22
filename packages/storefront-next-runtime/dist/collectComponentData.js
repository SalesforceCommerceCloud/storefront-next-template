//#region src/design/registry/collectComponentData.ts
/**
* Recursively collect component data promises from regions via client loaders.
*/
function collectClientComponentData(ctx, regions, map) {
	if (!regions) return;
	for (const region of regions) for (const comp of region.components || []) {
		try {
			if (Boolean(ctx.registry.getLoaderNames(comp.typeId)?.clientLoader)) map[comp.id] = ctx.registry.callLoader(comp.typeId, {
				componentData: comp,
				locale: ctx.locale
			}, "clientLoader");
		} catch (error) {
			map[comp.id] = Promise.reject(error);
		}
		if (comp.regions && comp.regions.length > 0) collectClientComponentData(ctx, comp.regions, map);
	}
}

//#endregion
export { collectClientComponentData as t };
//# sourceMappingURL=collectComponentData.js.map