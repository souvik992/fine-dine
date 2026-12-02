# Ownly

Ownly is an optional sales channel in DinePOS. It starts off for all outlets, including upgrades. The POS uses its existing PosiNext Cloud connection for orders, billing, menu publication and status updates.

## Connect an outlet

1. Deploy the Ownly-enabled [PosiNext Cloud hub](https://github.com/souvik992/posinext-cloud). Set `OWNLY_API_BASE_URL` to the HTTPS base URL provided by Ownly and `HUB_PUBLIC_URL` to the public HTTPS hub URL. Optionally set `OWNLY_DEFAULT_IMAGE_URL` to a public HTTPS image for dishes that have no photo.
2. In the hub admin, open the paired store and find **Ownly**. Enter the Ownly restaurant ID, the API key, the inventory `Basic …` authorization value and the inbound webhook key. Enable the link. Register the three webhook URLs shown there with Ownly using the same inbound key. The menu callback URL is sent by the hub with each publication.
3. In DinePOS, open **Settings › Online orders**, enable **Take online orders** and **Ownly**, and save. Open **Menu sync for Ownly** to choose which dishes and prices to publish. Add photos for all listed dishes if the hub has no fallback image.
4. In **Settings › Serviceability**, check the store location, online opening hours and packaging charge. Ownly receives those settings with the menu. Manage Ownly's delivery coverage in Ownly. The POS delivery bands and pickup rules apply to website and app orders.
5. Check Ownly's menu confirmation and ordering status on the hub store page. The outlet must have an open business day and a live POS connection to take orders.

## Operate Ownly

- Use the Ownly switch on **Online orders** to pause or resume selling. Use **Menu on/off** to change whether an individual dish sells on Ownly. Both changes reach Ownly through the hub.
- Accept, reject, mark ready or cancel orders from the same board. Ownly sends its rider's progress. Staff advance deliveries made by their own riders. **Get contact number** requests a masked phone number and call PIN from Ownly.
- The POS bills at the configured Ownly menu prices. The order card shows the Ownly customer total and merchant bill separately when platform charges or promotions make them differ. Platform-collected payments settle as **Other**. Cash collected by your own rider settles at delivery.

[Ownly POS integration reference](https://docs.ownly.food/)
