module.exports = {
  printWidth: 100,
  tabWidth: 2,
  singleQuote: true,
  trailingComma: 'none',
  semi: false,
  // Markdown の表を、列を揃えずに詰めた形で出す。揃えるための空白と `-` は AI が読むたびに文脈を埋めるため
  plugins: ['./scripts/prettier/compactMarkdownTables.mjs'],
  overrides: [
    {
      // 1行に収まるオブジェクトはインラインに畳む（行数を減らして一覧性を上げる）。既定の preserve は
      // 書き手の改行を残し、1行に収まるオブジェクトも展開されたまま通ってしまう
      files: ['*.ts', '*.tsx'],
      options: { objectWrap: 'collapse' }
    }
  ]
}
