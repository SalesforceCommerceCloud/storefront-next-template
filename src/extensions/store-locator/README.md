# Store Locator

Store search, store selection and the preferred-store flow. See
[README-STORE-SELECTION.md](../../../docs/README-STORE-SELECTION.md) and
[README-PREFERRED-STORE.md](../../../docs/README-PREFERRED-STORE.md) for selection and persistence.

## UITargets

| Target ID | Mounted in | Purpose |
| --- | --- | --- |
| `sfcc.storeLocator.store.map` | `StoreDetails` (store list only) | Per-store map. Default content shows the store's `image` URL. |

### Store map

Each store from Shopper Stores `searchStores` can carry an `image` URL. When it is a non-empty string, the
store list shows it as a decorative, lazy-loaded, fixed-aspect (16:9) image. With no `image`, or if it fails to load,
nothing is rendered and no space is reserved.

- **No map provider is built in.** There is no map SDK, geocoding, routing or Google Maps link by default.
- **The `image` must be a map URL.** In Business Manager the field is described as "store image"; if it holds a
  photo, a photo is shown.
- **Allow the image host.** The default CSP `img-src` allows only Commerce Cloud hosts. Add other hosts as
  described in [README-SECURITY-HEADERS.md](../../../docs/README-SECURITY-HEADERS.md), using a specific host
  (e.g. `maps.example.com`), not a wildcard: any value in the `image` field would then make a request to any host.
- **Use `https://`.** On an HTTPS storefront the browser blocks `http://` images as mixed content. The image then
  fails to load and nothing is rendered.

### Replace the map

Register a component on the target in `target-config.json`, and read the Shopper Stores `Store` with
`useStoreMap()` (`id`, `name`, address fields, `latitude`, `longitude`, `image`, ...):

```tsx
import { useStoreMap } from '@/extensions/store-locator/context/store-map';

export default function StoreMapLink() {
    const store = useStoreMap();
    if (store?.latitude == null || store.longitude == null) return null;
    return (
        <a
            className="col-span-2 md:col-span-2 md:col-start-2 text-sm underline"
            href={`https://www.google.com/maps/search/?api=1&query=${store.latitude},${store.longitude}`}>
            View {store.name} on a map
        </a>
    );
}
```

The target sits directly inside the `StoreDetails` grid, so a replacement should place itself with the
`col-span-2 md:col-span-2 md:col-start-2` classes. The list item is a `<label>` around a radio, so avoid nesting
interactive controls other than links.

The target is inside the radio's `<label>`, so any text or `alt` text a replacement renders becomes part of that
radio's accessible name, and screen readers read it for every store in the list. The example link above would be
announced as "View Downtown Store on a map" as part of each radio. Keep replacement text short, and give
a replacement `<img>` `alt=""` as the default image does (the address is already in the adjacent text).
