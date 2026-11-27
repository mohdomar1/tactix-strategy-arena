import tsParser from "@typescript-eslint/parser";
const rules = {
  "no-dupe-keys": "error",
  "no-duplicate-case": "error",
  "no-debugger": "error",
  "no-fallthrough": ["error", { allowEmptyCase: true }],
  "no-unsafe-finally": "error",
  "no-unreachable": "error",
  "valid-typeof": "error",
  eqeqeq: ["error", "smart"],
};
export default [
  { files: ["**/*.{js,mjs,ts}"], rules },
  { files: ["**/*.ts"], languageOptions: { parser: tsParser } },
];
