import { Request, Response } from "express";
import { pool } from "../db";
import { RowDataPacket, ResultSetHeader } from "mysql2";

// ─── Shared helpers ───────────────────────────────────────────────────────────
const splitParam = (value: unknown): string[] =>
  typeof value === "string"
    ? value
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean)
    : [];

// The site sends "Men" and "Women", the database stores "MAN" and "WOMAN"
const DEPARTMENT_NAMES: Record<string, string> = {
  men: "MAN",
  man: "MAN",
  women: "WOMAN",
  woman: "WOMAN",
};
const splitDepartments = (value: unknown): string[] =>
  splitParam(value).map((d) => DEPARTMENT_NAMES[d.toLowerCase()] ?? d);

// Escape LIKE wildcards so a search for "50%" is treated as plain text
const likeTerm = (word: string) => `%${word.replace(/[\\%_]/g, "\\$&")}%`;

// The frontend reads product.images as an array. Loading them in one extra
// query keeps the main query free of row-multiplying joins.
const attachImages = async <T extends RowDataPacket>(
  products: T[],
): Promise<T[]> => {
  if (products.length === 0) return products;
  const [imageRows] = await pool.query<RowDataPacket[]>(
    "SELECT product_id, image_url FROM images WHERE product_id IN (?) ORDER BY image_id",
    [products.map((p) => p.id)],
  );
  const byProduct = new Map<number, string[]>();
  for (const row of imageRows) {
    const list = byProduct.get(row.product_id) ?? [];
    list.push(row.image_url);
    byProduct.set(row.product_id, list);
  }
  for (const product of products) {
    (product as any).images = byProduct.get(product.id) ?? [];
  }
  return products;
};

// Homepage category tiles: one recent product per category pattern
const TILE_PATTERNS: Record<string, string> = {
  coats: "coat|overcoat|trench|parka|peacoat",
  jackets: "jacket|bomber|puffer|windbreaker|anorak",
  suits: "suit|blazer|tuxedo|waistcoat|sportcoat",
  tops: "shirt|blouse|tee|t-shirt|camisole|tank|polo|overshirt",
  knitwear: "knit|sweater|jumper|cardigan|pullover",
  jeans: "jean|denim",
  trousers: "trouser|chino|slacks|cargo",
  shorts: "short|bermuda",
  dresses: "dress|gown",
  skirts: "skirt|skort",
  activewear: "activewear|legging|tracksuit|gym|training|sport",
  jumpsuits: "jumpsuit|playsuit|romper|overall",
  shoes: "shoe|boot|sneaker|loafer|sandal|trainer",
  bags: "bag|tote|clutch|backpack|crossbody|handbag",
  accessories: "belt|scarf|hat|cap|beanie|glove|sunglasses|wallet",
  jewelry: "jewelry|jewellery|necklace|earring|ring|bracelet|brooch",
};

// "Jumpsuit with belt" is a jumpsuit, so only the words before "with" count
const NAME_HEAD = "SUBSTRING_INDEX(LOWER(p.product_name), ' with ', 1)";

// "bags" -> "bag", "dresses" -> "dress". "shorts" stays: "short" is a length
export const singular = (word: string): string => {
  if (word.length < 4 || /^shorts$/i.test(word) || /ss$/i.test(word))
    return word;
  return /(ss|sh|ch|x)es$/i.test(word)
    ? word.replace(/es$/i, "")
    : word.replace(/s$/i, "");
};

// Words that mean the product is something else, even though the name matches.
// A "shirt dress" is a dress, not a shirt.
const CATEGORY_EXCLUDES: Record<string, string> = {
  trouser: "short shorts suit blazer dress skirt",
  pant: "short shorts suit blazer dress skirt",
  jean: "short shorts skirt dress jacket shirt cap hat bag shoe",
  shorts: "jacket coat boot skirt dress",
  shirt: "jacket coat blazer dress skirt pant trouser",
  top: "jacket coat bag handle stitched shoe sneaker trainer skirt pant",
  jacket: "shirt dress skirt pant blazer suit",
  blazer: "bomber puffer",
  coat: "shirt dress skirt pant",
  dress: "shirt pant trouser shoe boot sneaker",
  suit: "swimsuit tracksuit bodysuit jumpsuit",
  boot: "jean pant trouser skirt dress shirt jacket bag",
  shoe: "jean pant trouser skirt dress shirt jacket bag horn",
  sneaker: "jean pant trouser skirt dress shirt jacket bag",
  sandal: "hair clip earring necklace bracelet belt bag dress skirt",
  bag: "jean pant trouser skirt dress shirt jacket boot shoe",
  denim: "cap hat bag shoe sneaker trainer",
  knit: "beanie hat cap scarf glove bag",
  knitwear: "beanie hat cap scarf glove bag",
  choker: "bodysuit top dress",
  belt: "jumpsuit jean pant trouser skirt dress shirt jacket coat bag",
  tie: "dye waist front dress shirt blouse pant",
  chain: "bag shoe boot loafer",
  ring: "zip detail bag shoe neck swimsuit bikini",
  heel: "sneaker trainer",
};

// Whole words only, singular or plural
const wordPattern = (words: string[]): string =>
  `(^|[^a-z0-9])(${words
    .map((w) => w.replace(/[^a-z0-9-]/g, "").replace(/-/g, "[- ]?"))
    .filter(Boolean)
    .join("|")})(s|es)?([^a-z0-9]|$)`;

export const buildCategoryPatterns = (
  search: string,
): { include: string | null; exclude: string | null } => {
  const terms = [
    ...new Set(
      search
        .toLowerCase()
        .split(/\s+/)
        .map(singular)
        .filter((w) => /[a-z0-9]/.test(w)),
    ),
  ];
  if (terms.length === 0) return { include: null, exclude: null };
  const excluded = [
    ...new Set(terms.flatMap((t) => CATEGORY_EXCLUDES[t]?.split(" ") ?? [])),
  ].filter((w) => !terms.includes(w));
  return {
    include: wordPattern(terms),
    exclude: excluded.length ? wordPattern(excluded) : null,
  };
};

const buildProductFilter = (query: Request["query"]) => {
  const conditions: string[] = [];
  const params: any[] = [];

  if (query.hideOOS === "true") conditions.push("p.available = 1");

  const brands = splitParam(query.brand);
  if (brands.length) {
    conditions.push("b.brand_name IN (?)");
    params.push(brands);
  }

  const departments = splitDepartments(query.departments);
  if (departments.length) {
    conditions.push("d.department_name IN (?)");
    params.push(departments);
  }

  const maxPrice = Number(query.maxPrice);
  if (query.maxPrice && Number.isFinite(maxPrice)) {
    conditions.push("p.product_price <= ?");
    params.push(maxPrice);
  }

  if (query.onSale === "true") {
    conditions.push("p.original_price > p.product_price");
  }

  const sizes = splitParam(query.sizes);
  if (sizes.length) {
    conditions.push(
      "EXISTS (SELECT 1 FROM sizes s WHERE s.product_id = p.product_id AND s.size_label IN (?))",
    );
    params.push(sizes);
  }

  const colors = splitParam(query.colors);
  if (colors.length) {
    conditions.push("p.product_color IN (?)");
    params.push(colors);
  }

  if (query.hasVideo === "true") {
    conditions.push(
      "EXISTS (SELECT 1 FROM videos v WHERE v.product_id = p.product_id)",
    );
  }

  const search = String(query.search || query.q || "").trim();
  if (query.mode === "category") {
    // Menu links send a list of similar words: any of them is a match
    const { include, exclude } = buildCategoryPatterns(search);
    if (include) {
      conditions.push(`${NAME_HEAD} REGEXP ?`);
      params.push(include);
    }
    if (exclude) {
      conditions.push(`${NAME_HEAD} NOT REGEXP ?`);
      params.push(exclude);
    }
  } else {
    // Typed searches: every word must appear in at least one searchable column
    for (const word of search.split(/\s+/).filter(Boolean)) {
      conditions.push(
        "(p.product_name LIKE ? OR b.brand_name LIKE ? OR p.product_color LIKE ? OR c.category_name LIKE ?)",
      );
      const term = likeTerm(singular(word));
      params.push(term, term, term, term);
    }
  }

  return { where: conditions.length ? conditions.join(" AND ") : "1 = 1", params };
};

const PRODUCT_FROM = `
  FROM products p
  JOIN brands b ON p.brand_id = b.brand_id
  JOIN departments d ON p.department_id = d.department_id
  LEFT JOIN categories c ON p.category_id = c.category_id`;

// User input never reaches ORDER BY directly, only a key into this map
const SORT_SQL: Record<string, string> = {
  newest: "p.created_at DESC",
  lowest: "p.product_price ASC",
  highest: "p.product_price DESC",
  discount:
    "CASE WHEN p.original_price > p.product_price THEN (p.original_price - p.product_price) / p.original_price ELSE 0 END DESC",
  trending:
    "(SELECT COUNT(DISTINCT ph.price_value) FROM price_history ph WHERE ph.product_id = p.product_id) DESC, p.updated_at DESC",
};

// ─── GET /api/products ────────────────────────────────────────────────────────
export const getProducts = async (req: Request, res: Response) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
    const offset = (page - 1) * limit;
    const orderBy = SORT_SQL[String(req.query.sort)] ?? SORT_SQL.newest;
    const { where, params } = buildProductFilter(req.query);

    const [[countRows], [productRows], [sizeRows], [colorRows]] =
      await Promise.all([
        pool.query<RowDataPacket[]>(
          `SELECT COUNT(*) AS total ${PRODUCT_FROM} WHERE ${where}`,
          params,
        ),
        pool.query<RowDataPacket[]>(
          `SELECT p.product_id AS id, p.brand_ext_id, p.product_name AS name,
                  p.product_price AS price, p.original_price AS originalPrice,
                  p.currency, p.product_link AS link, p.product_color AS color,
                  p.available, b.brand_name AS brand,
                  d.department_name AS department, c.category_name AS category
           ${PRODUCT_FROM}
           WHERE ${where}
           ORDER BY p.available DESC, ${orderBy}, p.product_id DESC
           LIMIT ? OFFSET ?`,
          [...params, limit, offset],
        ),
        pool.query<RowDataPacket[]>(
          `SELECT DISTINCT sz.size_label AS size
           ${PRODUCT_FROM}
           JOIN sizes sz ON sz.product_id = p.product_id
           WHERE ${where} AND sz.size_label <> ''
           ORDER BY size`,
          params,
        ),
        pool.query<RowDataPacket[]>(
          `SELECT p.product_color AS color, COUNT(*) AS total
           ${PRODUCT_FROM}
           WHERE ${where} AND p.product_color REGEXP '[a-zA-Z]'
             AND p.product_color <> 'Default'
           GROUP BY p.product_color
           ORDER BY total DESC
           LIMIT 50`,
          params,
        ),
      ]);

    const total = Number(countRows[0]?.total || 0);
    return res.status(200).json({
      products: await attachImages(productRows),
      totalCount: total,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      availableSizes: sizeRows.map((r) => r.size),
      availableColors: colorRows.map((r) => r.color),
    });
  } catch (error) {
    console.error("Error fetching products:", error);
    res.status(500).json({ message: "Server Error" });
  }
};

// ─── GET /api/products/:id ────────────────────────────────────────────────────
export const getProductById = async (req: Request, res: Response) => {
  try {
    const numericId = /^\d+$/.test(String(req.params.id))
      ? Number(req.params.id)
      : 0;
    const [productRows] = await pool.query<RowDataPacket[]>(
      `SELECT p.product_id AS id,p.product_id,p.brand_ext_id,p.product_name AS name,p.product_price AS price,
p.original_price AS originalPrice,p.currency,p.product_link AS link,p.product_color AS color,p.available,b.brand_name AS brand,
p.product_description AS description,p.product_composition AS composition,p.is_campaign_hero AS isCampaignHero,
d.department_name AS department,c.category_name AS category
FROM products p 
LEFT JOIN brands b ON p.brand_id = b.brand_id 
LEFT JOIN departments d ON p.department_id = d.department_id
LEFT JOIN categories c ON p.category_id = c.category_id
WHERE p.product_id = ? OR p.brand_ext_id = ?
ORDER BY p.product_id = ? DESC
LIMIT 1`,
      // brand_ext_id keeps product links shared before the MySQL move working
      [numericId, req.params.id, numericId],
    );

    const product = productRows[0];
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    const [imagesRows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM images i LEFT JOIN products p ON i.product_id = p.product_id WHERE i.product_id = ?",
      [product.product_id],
    );
    product.images = imagesRows;
    const [videosRows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM videos v LEFT JOIN products p ON v.product_id = p.product_id WHERE v.product_id = ?",
      [product.product_id],
    );
    product.videos = videosRows.map((r) => r.video_url);

    const [priceHistoryRows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM price_history LEFT JOIN products p ON price_history.product_id = p.product_id WHERE price_history.product_id = ? ORDER BY price_history.recorded_at ASC",
      [product.product_id],
    );
    product.priceHistory = priceHistoryRows;

    const [sizesRows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM sizes s LEFT JOIN products p ON s.product_id = p.product_id WHERE s.product_id = ?",
      [product.product_id],
    );
    product.sizes = sizesRows;
    product.priceHistory = priceHistoryRows.map((r) => ({
      price: Number(r.price_value),
      date: r.recorded_at,
    }));
    product.sizes = sizesRows.map((r) => r.size_label);
    product.images = imagesRows.map((r) => r.image_url);
    return res.status(200).json(product);
  } catch (error) {
    console.error("Error fetching product:", error);
    res.status(500).json({ message: "Server Error" });
  }
};

// ─── DELETE /api/admin/products/:id ──────────────────────────────────────────
export const deleteProduct = async (req: Request, res: Response) => {
  try {
    const productId = req.params.id;
    const [result] = await pool.query<ResultSetHeader>(
      "DELETE FROM products WHERE product_id = ?",
      [productId],
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: "Product not found" });
    }
    return res.status(200).json({ message: "Product permanently deleted" });
  } catch (error) {
    console.error("Error deleting product:", error);
    res.status(500).json({ message: "Server Error" });
  }
};

// ─── GET /api/products/featured ──────────────────────────────────────────────
export const getFeaturedProducts = async (req: Request, res: Response) => {
  try {
    const conditions: string[] = ["p.available = 1"];
    const params: any[] = [];
    if (req.query.departments) {
      conditions.push("d.department_name IN (?)");
      params.push(splitDepartments(req.query.departments));
    }
    const WHERE = conditions.join(" AND ");
    const baseSelect = `
  p.product_id AS id,
  p.brand_ext_id,
  p.product_name AS name,
  p.product_price AS price,
  p.original_price AS originalPrice,
  p.currency,
  p.product_link AS link,
  p.product_color AS color,
  p.available,
  b.brand_name AS brand,
  d.department_name AS department,
  (SELECT MIN(i.image_url) FROM images i WHERE i.product_id = p.product_id) AS primary_image
`;
    const [[onSaleRows], [newInRows], [withVideoRows], [campaignHeroRows]] =
      await Promise.all([
        pool.query<RowDataPacket[]>(
          `SELECT ${baseSelect} FROM products p 
          JOIN brands b ON p.brand_id = b.brand_id 
       JOIN departments d ON p.department_id = d.department_id 
       WHERE ${WHERE} AND p.original_price > p.product_price 
       ORDER BY (p.original_price - p.product_price) DESC LIMIT 12`,
          [...params],
        ),
        pool.query<RowDataPacket[]>(
          `SELECT ${baseSelect} FROM products p 
       JOIN brands b ON p.brand_id = b.brand_id 
       JOIN departments d ON p.department_id = d.department_id 
       WHERE ${WHERE} 
       ORDER BY p.created_at DESC LIMIT 15`,
          [...params],
        ),
        pool.query<RowDataPacket[]>(
          `SELECT ${baseSelect} FROM products p 
       JOIN brands b ON p.brand_id = b.brand_id 
       JOIN departments d ON p.department_id = d.department_id 
       WHERE ${WHERE} AND EXISTS (SELECT 1 FROM videos v WHERE v.product_id = p.product_id) 
       ORDER BY p.created_at DESC LIMIT 20`,
          [...params],
        ),
        pool.query<RowDataPacket[]>(
          `SELECT ${baseSelect} FROM products p 
       JOIN brands b ON p.brand_id = b.brand_id 
       JOIN departments d ON p.department_id = d.department_id 
       WHERE ${WHERE} AND p.is_campaign_hero = 1 
       ORDER BY p.created_at DESC LIMIT 30`,
          [...params],
        ),
      ]);
    const tileEntries = await Promise.all(
      Object.entries(TILE_PATTERNS).map(async ([key, pattern]) => {
        const [rows] = await pool.query<RowDataPacket[]>(
          `SELECT p.product_id AS id, p.product_name AS name, p.product_price AS price,
       p.original_price AS originalPrice, p.currency, p.product_link AS link,
       b.brand_name AS brand, d.department_name AS department, c.category_name AS category
       FROM products p
       JOIN brands b ON p.brand_id = b.brand_id
       JOIN departments d ON p.department_id = d.department_id
       JOIN categories c ON p.category_id = c.category_id
       WHERE ${WHERE} AND c.category_name REGEXP ?
       AND EXISTS (SELECT 1 FROM images i WHERE i.product_id = p.product_id)
       ORDER BY p.created_at DESC LIMIT 1`,
          [...params, pattern],
        );
        await attachImages(rows);
        return [key, rows[0] ?? null] as const;
      }),
    );
    await Promise.all(
      [onSaleRows, newInRows, withVideoRows, campaignHeroRows].map(attachImages),
    );
    return res.status(200).json({
      onSale: onSaleRows,
      newIn: newInRows,
      withVideo: withVideoRows,
      campaignHeroes: campaignHeroRows,
      categoryTiles: Object.fromEntries(tileEntries),
    });
  } catch (error) {
    console.error("Error fetching featured:", error);
    return res.status(500).json({ message: "Server Error" });
  }
};

// ─── GET /api/products/suggestions ───────────────────────────────────────────
export const getSearchSuggestions = async (req: Request, res: Response) => {
  try {
    const q = (req.query.q as string)?.trim();
    if (!q || q.length < 2) return res.status(200).json([]);

    const [suggestionsRows] = await pool.query<RowDataPacket[]>(
      "SELECT DISTINCT product_name FROM products p WHERE product_name LIKE ? AND available = 1 LIMIT 10",
      [`%${q}%`],
    );
    const suggestions = suggestionsRows.map((row) => row.product_name);

    return res.status(200).json(suggestions);
  } catch (error) {
    console.error("Suggestions error:", error);
    res.status(200).json([]);
  }
};

// ─── GET /api/categories ──────────────────────────────────────────────────────
export const getCategories = async (req: Request, res: Response) => {
  try {
    const [categoriesRows] = await pool.query<RowDataPacket[]>(
      "SELECT DISTINCT category_name FROM categories",
    );
    return res.status(200).json(categoriesRows.map((r) => r.category_name));
  } catch (error) {
    console.error("Error fetching categories:", error);
    return res.status(500).json({ message: "Server Error" });
  }
};

// ─── DELETE /api/products/:id/media ──────────────────────────────────────────
export const deleteProductMedia = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { id } = req.params;
    const { mediaUrls } = req.body;

    if (!Array.isArray(mediaUrls) || mediaUrls.length === 0) {
      res.status(400).json({ error: "No media URLs provided." });
      return;
    }
    const [productRows] = await pool.query<RowDataPacket[]>(
      "SELECT product_id FROM products WHERE product_id = ?",
      [id],
    );
    const product = productRows[0];
    if (!product) {
      res.status(404).json({ error: "Product not found" });
      return;
    }
    const deleteProducts = await pool.query<ResultSetHeader>(
      "DELETE FROM images WHERE product_id = ? AND image_url IN (?)",
      [id, mediaUrls],
    );
    const deleteVideos = await pool.query<ResultSetHeader>(
      "DELETE FROM videos WHERE product_id = ? AND video_url IN (?)",
      [id, mediaUrls],
    );

    res.status(200).json({ message: "Media deleted successfully" });
    return;
  } catch (error) {
    console.error("[ProductController] Delete Media Error:", error);
    res.status(500).json({ error: "Failed to delete media." });
  }
};

// ─── GET /api/products/:id/related ───────────────────────────────────────────
export const getRelatedProducts = async (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    const [productRows] = await pool.query<RowDataPacket[]>(
      `SELECT product_id, department_id, category_id FROM products
       WHERE product_id = ? OR brand_ext_id = ? ORDER BY product_id = ? DESC LIMIT 1`,
      [id, id, id],
    );
    const product = productRows[0];
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    const [relatedRows] = await pool.query<RowDataPacket[]>(
      `SELECT p.product_id AS id, p.brand_ext_id,  p.product_name AS name,  p.product_price AS price,  p.original_price AS originalPrice, p.currency, 
p.product_link AS link, p.product_color AS color, p.available, b.brand_name AS brand, d.department_name AS department, (SELECT MIN(i.image_url) FROM images i WHERE i.product_id = p.product_id) AS primary_image 
FROM products p  JOIN brands b ON p.brand_id = b.brand_id JOIN departments d ON p.department_id = d.department_id
 WHERE p.department_id = ? AND p.category_id = ? AND p.product_id != ? AND p.available = 1
  LIMIT 4`,
      [product.department_id, product.category_id, product.product_id],
    );
    const relatedProducts = await attachImages(relatedRows);
    return res.status(200).json(relatedProducts);
  } catch (error) {
    console.error("Error fetching related products:", error);
    res.status(500).json({ message: "Server Error" });
  }
};

// ─── GET /api/products/trending ──────────────────────────────────────────────
export const getTrendingProducts = async (req: Request, res: Response) => {
  try {
    const conditions: string[] = ["p.available = 1"];
    const params: any[] = [];
    if (req.query.departments) {
      conditions.push("d.department_name IN (?)");
      params.push(splitDepartments(req.query.departments));
    }
    const WHERE = conditions.join(" AND ");
    const [resultRows] = await pool.query<RowDataPacket[]>(
      `SELECT p.product_id AS id, p.brand_ext_id, p.product_name AS name, p.product_price AS price, p.original_price AS originalPrice,
  p.currency, p.product_link AS link, p.product_color AS color, p.available, b.brand_name AS brand, d.department_name AS department, (SELECT MIN(i.image_url) FROM images i WHERE i.product_id = p.product_id) AS primary_image 
  FROM products p JOIN brands b ON p.brand_id = b.brand_id JOIN departments d ON p.department_id = d.department_id
  WHERE ${WHERE} ORDER BY (p.original_price - p.product_price) DESC, p.updated_at DESC LIMIT 12`,
      [...params],
    );
    const results = await attachImages(resultRows);
    return res.status(200).json(results);
  } catch (error) {
    console.error("Error fetching trending products:", error);
    return res.status(500).json({ message: "Server Error" });
  }
};
