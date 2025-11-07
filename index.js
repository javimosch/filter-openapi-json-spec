#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

/**
 * Advanced OpenAPI Spec Filter - v2
 *
 * Features:
 * - Filter endpoints by path, operationId, tag, or method
 * - Recursively extract all referenced components (schemas, parameters, responses, etc.)
 * - Dry-run mode to preview without writing files
 * - Detailed statistics and validation
 * - Support for exact path matching or multiple endpoints
 *
 * Usage Examples:
 * filter-openapi-json-spec --path "/users/{id}" --dry-run
 * filter-openapi-json-spec --paths "/users,/auth/login" --output subset.json
 * filter-openapi-json-spec --filter "bin_collection" --by path --output filtered.json
 * filter-openapi-json-spec --tag "Authentication" --output auth-spec.json
 */

class OpenAPIFilter {
  constructor(spec) {
    this.spec = spec;
    this.collectedComponents = {
      schemas: {},
      parameters: {},
      responses: {},
      requestBodies: {},
      headers: {},
      examples: {},
      securitySchemes: {},
    };
    this.processedRefs = new Set();
  }

  /**
   * Find all $ref references in an object recursively
   */
  findAllRefs(obj, refs = new Set()) {
    if (!obj || typeof obj !== "object") return refs;

    if (Array.isArray(obj)) {
      obj.forEach((item) => this.findAllRefs(item, refs));
      return refs;
    }

    for (const [key, value] of Object.entries(obj)) {
      if (key === "$ref" && typeof value === "string") {
        refs.add(value);
      } else if (typeof value === "object") {
        this.findAllRefs(value, refs);
      }
    }

    return refs;
  }

  /**
   * Extract a single component and its nested references
   */
  extractComponent(ref) {
    // Avoid processing the same reference multiple times
    if (this.processedRefs.has(ref)) return;
    this.processedRefs.add(ref);

    // Parse the reference (e.g., "#/components/schemas/User")
    const match = ref.match(/^#\/components\/([^/]+)\/(.+)$/);
    if (!match) return;

    const [, category, name] = match;

    // Check if component exists in original spec
    if (!this.spec.components?.[category]?.[name]) {
      console.warn(`Warning: Referenced component not found: ${ref}`);
      return;
    }

    // Add component to collection
    if (!this.collectedComponents[category]) {
      this.collectedComponents[category] = {};
    }
    this.collectedComponents[category][name] =
      this.spec.components[category][name];

    // Recursively find and extract nested references
    const nestedRefs = this.findAllRefs(this.spec.components[category][name]);
    nestedRefs.forEach((nestedRef) => this.extractComponent(nestedRef));
  }

  /**
   * Extract all components referenced by the given paths
   */
  extractReferencedComponents(paths) {
    // Reset collections
    this.collectedComponents = {
      schemas: {},
      parameters: {},
      responses: {},
      requestBodies: {},
      headers: {},
      examples: {},
      securitySchemes: {},
    };
    this.processedRefs = new Set();

    // Find all references in the filtered paths
    const allRefs = this.findAllRefs(paths);

    // Extract each reference and its nested dependencies
    allRefs.forEach((ref) => this.extractComponent(ref));

    // Remove empty categories
    const cleanedComponents = {};
    for (const [category, items] of Object.entries(this.collectedComponents)) {
      if (Object.keys(items).length > 0) {
        cleanedComponents[category] = items;
      }
    }

    return cleanedComponents;
  }

  /**
   * Filter paths by exact path match
   */
  filterByExactPaths(pathList) {
    const filteredPaths = {};

    pathList.forEach((pathKey) => {
      if (this.spec.paths?.[pathKey]) {
        filteredPaths[pathKey] = this.spec.paths[pathKey];
      } else {
        console.warn(`Warning: Path not found: ${pathKey}`);
      }
    });

    return filteredPaths;
  }

  /**
   * Filter paths by pattern matching
   */
  filterByPattern(pattern, by = "path") {
    const filteredPaths = {};
    const patterns = Array.isArray(pattern) ? pattern : [pattern];

    for (const [pathKey, pathItem] of Object.entries(this.spec.paths || {})) {
      let shouldInclude = false;

      if (by === "path") {
        // Match against path string
        shouldInclude = patterns.some((p) =>
          pathKey.toLowerCase().includes(p.toLowerCase()),
        );
      } else if (by === "operationId" || by === "tag") {
        // Check all operations in the path
        for (const [method, operation] of Object.entries(pathItem)) {
          if (
            ![
              "get",
              "post",
              "put",
              "delete",
              "patch",
              "options",
              "head",
              "trace",
            ].includes(method)
          ) {
            continue;
          }

          if (by === "operationId") {
            const opId = operation.operationId || "";
            if (
              patterns.some((p) => opId.toLowerCase().includes(p.toLowerCase()))
            ) {
              shouldInclude = true;
              break;
            }
          } else if (by === "tag") {
            const tags = operation.tags || [];
            if (
              patterns.some((p) =>
                tags.some((t) => t.toLowerCase().includes(p.toLowerCase())),
              )
            ) {
              shouldInclude = true;
              break;
            }
          }
        }
      }

      if (shouldInclude) {
        filteredPaths[pathKey] = pathItem;
      }
    }

    return filteredPaths;
  }

  /**
   * Create a subset OpenAPI specification
   */
  createSubset(filteredPaths) {
    const components = this.extractReferencedComponents(filteredPaths);

    const subset = {
      openapi: this.spec.openapi || "3.0.0",
      info: {
        ...this.spec.info,
        title: `${this.spec.info?.title || "API"} - Filtered Subset`,
        description: `Filtered subset containing ${Object.keys(filteredPaths).length} path(s)`,
      },
      paths: filteredPaths,
      components: components,
    };

    // Copy optional top-level properties if they exist
    if (this.spec.servers) subset.servers = this.spec.servers;
    if (this.spec.security) subset.security = this.spec.security;
    if (this.spec.tags) subset.tags = this.spec.tags;
    if (this.spec.externalDocs) subset.externalDocs = this.spec.externalDocs;

    return subset;
  }

  /**
   * Get statistics about the filtered spec
   */
  getStatistics(filteredPaths, components) {
    const stats = {
      paths: Object.keys(filteredPaths).length,
      operations: 0,
      components: {},
    };

    // Count operations
    for (const pathItem of Object.values(filteredPaths)) {
      for (const method of Object.keys(pathItem)) {
        if (
          [
            "get",
            "post",
            "put",
            "delete",
            "patch",
            "options",
            "head",
            "trace",
          ].includes(method)
        ) {
          stats.operations++;
        }
      }
    }

    // Count components by category
    for (const [category, items] of Object.entries(components)) {
      stats.components[category] = Object.keys(items).length;
    }

    return stats;
  }
}

/**
 * Parse command line arguments
 */
function parseArgs() {
  const args = process.argv.slice(2);
  const options = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const value =
        args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : true;
      options[key] = value;
      if (value !== true) i++;
    }
  }

  return options;
}

/**
 * Display usage information
 */
function showUsage() {
  console.log(`
Advanced OpenAPI Spec Filter - v2

Usage:
  filter-openapi-json-spec [options]

Options:
  --path <path>           Exact path to filter (e.g., "/users/{id}")
  --paths <paths>         Comma-separated list of exact paths
  --filter <pattern>      Pattern to filter by (default: path matching)
  --by <method>           Filter method: path, operationId, tag (default: path)
  --tag <tag>             Filter by tag name
  --input <file>          Input OpenAPI spec file (default: ./docs.json)
  --output <file>         Output file path (default: filtered-openapi.json)
  --dry-run               Preview without writing output file
  --stats                 Show detailed statistics
  --help                  Show this help message

Examples:
  # Filter a single endpoint (dry-run)
  filter-openapi-json-spec --path "/users/{id}" --dry-run

  # Filter multiple endpoints
  filter-openapi-json-spec --paths "/users,/auth/login" --output api-subset.json

  # Filter by pattern
  filter-openapi-json-spec --filter "bin_collection" --output filtered.json

  # Filter by tag
  filter-openapi-json-spec --tag "Authentication" --output auth-api.json

  # Filter by operationId
  filter-openapi-json-spec --filter "getUser" --by operationId --output user-api.json
  `);
}

/**
 * Main execution
 */
async function main() {
  const options = parseArgs();

  // Show help
  if (options.help) {
    showUsage();
    process.exit(0);
  }

  // Validate required options
  if (!options.path && !options.paths && !options.filter && !options.tag) {
    console.error(
      "Error: You must specify --path, --paths, --filter, or --tag\n",
    );
    showUsage();
    process.exit(1);
  }

  const inputFile = options.input || path.join(__dirname, "docs.json");
  const outputFile = options.output || "filtered-openapi.json";
  const dryRun = options["dry-run"] === true;
  const showStats = options.stats === true || dryRun;

  console.log("=".repeat(60));
  console.log("OpenAPI Spec Filter v2");
  console.log("=".repeat(60));
  console.log(`Input:  ${inputFile}`);
  if (!dryRun) {
    console.log(`Output: ${outputFile}`);
  } else {
    console.log("Mode:   DRY RUN (no output file will be written)");
  }
  console.log("=".repeat(60));

  try {
    // Read and parse the OpenAPI spec
    console.log("\n📖 Reading OpenAPI specification...");
    const specContent = fs.readFileSync(inputFile, "utf8");
    const spec = JSON.parse(specContent);
    console.log(
      `✓ Loaded spec: ${spec.info?.title || "Unknown"} v${spec.info?.version || "Unknown"}`,
    );
    console.log(
      `✓ Total paths in source: ${Object.keys(spec.paths || {}).length}`,
    );

    // Initialize filter
    const filter = new OpenAPIFilter(spec);

    // Determine filter method and apply
    let filteredPaths;

    if (options.path) {
      console.log(`\n🔍 Filtering by exact path: ${options.path}`);
      filteredPaths = filter.filterByExactPaths([options.path]);
    } else if (options.paths) {
      const pathList = options.paths.split(",").map((p) => p.trim());
      console.log(`\n🔍 Filtering by exact paths: ${pathList.join(", ")}`);
      filteredPaths = filter.filterByExactPaths(pathList);
    } else if (options.tag) {
      console.log(`\n🔍 Filtering by tag: ${options.tag}`);
      filteredPaths = filter.filterByPattern(options.tag, "tag");
    } else if (options.filter) {
      const by = options.by || "path";
      console.log(`\n🔍 Filtering by ${by}: ${options.filter}`);
      const patterns = options.filter.split(",").map((p) => p.trim());
      filteredPaths = filter.filterByPattern(patterns, by);
    }

    // Create subset
    console.log("⚙️  Creating subset specification...");
    const subset = filter.createSubset(filteredPaths);

    // Get statistics
    const stats = filter.getStatistics(filteredPaths, subset.components);

    // Display statistics
    console.log("\n" + "=".repeat(60));
    console.log("📊 RESULTS");
    console.log("=".repeat(60));
    console.log(`Paths:      ${stats.paths}`);
    console.log(`Operations: ${stats.operations}`);
    console.log("\nComponents extracted:");
    for (const [category, count] of Object.entries(stats.components)) {
      if (count > 0) {
        console.log(`  - ${category}: ${count}`);
      }
    }

    if (showStats) {
      console.log("\n📋 Filtered Paths:");
      Object.keys(filteredPaths).forEach((p) => {
        const methods = Object.keys(filteredPaths[p])
          .filter((m) =>
            [
              "get",
              "post",
              "put",
              "delete",
              "patch",
              "options",
              "head",
              "trace",
            ].includes(m),
          )
          .map((m) => m.toUpperCase())
          .join(", ");
        console.log(`  ${p} [${methods}]`);
      });
    }

    // Write output
    if (!dryRun) {
      console.log(`\n💾 Writing output to: ${outputFile}`);
      fs.writeFileSync(outputFile, JSON.stringify(subset, null, 2));
      const fileSize = fs.statSync(outputFile).size;
      const fileSizeMB = (fileSize / 1024 / 1024).toFixed(2);
      console.log(`✓ Output file created (${fileSizeMB} MB)`);
    }

    console.log("\n" + "=".repeat(60));
    console.log("✅ Done!");
    console.log("=".repeat(60));
  } catch (error) {
    console.error("\n❌ Error:", error.message);
    if (error.stack) {
      console.error("\nStack trace:");
      console.error(error.stack);
    }
    process.exit(1);
  }
}

// Run if called directly
if (require.main === module) {
  main();
}

// Export for testing
module.exports = { OpenAPIFilter, parseArgs };
