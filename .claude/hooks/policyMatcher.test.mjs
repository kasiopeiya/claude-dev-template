// 責務: policyMatcher の判定ロジックと、全ポリシーの `hook.applies-to` の宣言が「沈黙しない」不変条件を検証する。
//
// 対象ファイルの実在には依存しない。policyMatcher はパスの実在を確かめず文字列としてマッチするため、
// 入力は合成パスで足りる。実ファイルに紐づけると、リネーム・削除で判定が正しくても
// 無関係にテストが壊れる。

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

import { convertGlobToRegExp, extractFrontmatter } from './frontmatterList.mjs'
import { parseAppliesTo } from './policyMatcher.mjs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const policyDir = resolve(scriptDir, '../../docs/policy')

// frontmatter に hook キーを書いたポリシーが、書式差や applies-to の書き忘れで1件もパースされない状態を
// 「沈黙」と呼ぶ。宣言はあるのに目次に一切出ない最悪の壊れ方であり、これを機械的に禁じる。
// 判定の起点は applies-to ではなく hook キーそのもの。applies-to を起点にすると、
// applies-to が丸ごと欠けた宣言を「宣言していない」と見なして素通りさせてしまう。
describe('ポリシー宣言の沈黙検知', () => {
  test('hook キーを持つ全ポリシーは1件以上のグロブにパースされる', () => {
    const declaringPolicies = readdirSync(policyDir)
      .filter((name) => name.endsWith('.md'))
      .map((name) => ({
        name,
        frontmatter: extractFrontmatter(readFileSync(resolve(policyDir, name), 'utf8'))
      }))
      .filter(({ frontmatter }) => frontmatter !== null && /^\s*hook:/m.test(frontmatter))
    const sut = parseAppliesTo

    for (const { name, frontmatter } of declaringPolicies) {
      assert.ok(
        sut(frontmatter).length >= 1,
        `${name}: hook キーがあるのに applies-to のパース結果が空（どのパスでも目次に出ない）`
      )
    }
  })
})

describe('applies-to のパース', () => {
  test('インライン配列・ブロックシーケンス・単一スカラーのどの書式でも同じグロブ配列に読める', () => {
    const inline = "hook:\n  applies-to: ['app/**/*.ts', 'app/**/*.tsx']"
    const block = "hook:\n  applies-to:\n    - 'app/**/*.ts'\n    - 'app/**/*.tsx'"
    const scalar = "hook:\n  applies-to: '**/*.md'"
    const sut = parseAppliesTo

    assert.deepEqual(sut(inline), ['app/**/*.ts', 'app/**/*.tsx'])
    assert.deepEqual(sut(block), ['app/**/*.ts', 'app/**/*.tsx'])
    assert.deepEqual(sut(scalar), ['**/*.md'])
  })

  // prettier は printWidth を超えたインライン配列を複数行へ折り返す。
  // 書き手の意図と無関係に発生する形なので、読めないとポリシーが黙って目次から消える。
  test('prettier が折り返した複数行インライン配列も同じグロブ配列に読める', () => {
    const wrapped =
      "hook:\n  applies-to:\n    [\n      'app/**/infrastructure/**/*.ts',\n      '**/*table*.ts',\n      '**/*Table*.ts'\n    ]"
    const wrappedWithTrailingComma =
      "hook:\n  applies-to:\n    [\n      'app/**/*.ts',\n      'app/**/*.tsx',\n    ]"
    const sut = parseAppliesTo

    assert.deepEqual(sut(wrapped), [
      'app/**/infrastructure/**/*.ts',
      '**/*table*.ts',
      '**/*Table*.ts'
    ])
    assert.deepEqual(sut(wrappedWithTrailingComma), ['app/**/*.ts', 'app/**/*.tsx'])
  })

  test('折り返し配列の後ろに別のキーが続いても、配列の中身だけを読む', () => {
    const followedByOtherKey =
      "hook:\n  applies-to:\n    [\n      'app/**/*.ts'\n    ]\n  other: value"
    const sut = parseAppliesTo

    assert.deepEqual(sut(followedByOtherKey), ['app/**/*.ts'])
  })

  test('ダブルクォートや空白のゆらぎがあっても同じグロブに読める', () => {
    const sut = parseAppliesTo

    assert.deepEqual(sut('hook:\n  applies-to: ["**/package.json"]'), ['**/package.json'])
    assert.deepEqual(sut('applies-to:\n  -   "infra/**/*.ts"'), ['infra/**/*.ts'])
  })

  test('applies-to の宣言が無ければ空になる', () => {
    const sut = parseAppliesTo

    assert.deepEqual(sut('name: foo\ndescription: bar'), [])
  })
})

describe('glob から正規表現への変換', () => {
  test('** はディレクトリを跨いでマッチする', () => {
    const sut = convertGlobToRegExp
    const deep = sut('app/**/*.ts')
    const prefixed = sut('**/config.ts')

    assert.ok(deep.test('app/x.ts'))
    assert.ok(deep.test('app/backend/usecase/x.ts'))
    assert.ok(!deep.test('other/x.ts'))
    assert.ok(!deep.test('app/x.tsx'))
    assert.ok(prefixed.test('config.ts'))
    assert.ok(prefixed.test('app/backend/config.ts'))
    assert.ok(!prefixed.test('app/config.ts.bak'))
  })

  test('* は単一階層に留まりディレクトリを跨がない', () => {
    const sut = convertGlobToRegExp
    const flat = sut('infra/*.ts')

    assert.ok(flat.test('infra/app.ts'))
    assert.ok(!flat.test('infra/lib/stack.ts'))
  })
})
