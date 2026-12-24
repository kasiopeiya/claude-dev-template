// 責務: クリーンアーキテクチャの一方向依存（内側→外側の import 禁止）を機械的に強制する
// フォルダはプロジェクトルート起点で書く（`**/usecase/**` にしない）。
// 先頭に `**/` を付けると test/usecase/ 配下のテストも実装として拾われ、
// テストが張る正当な依存（ユースケースのテストが infrastructure の fake を使う等）が違反になる。
// extendedDependencies: 既定では import 宣言しか依存に数えず、`export … from` と動的 import() の違反を見逃すため渡す

import { projectFiles } from 'archunit'

describe('レイヤー境界: 内側は外側を import しない', () => {
  it('domain は usecase を import しない', async () => {
    await expect(
      projectFiles().inFolder('domain/**').shouldNot().dependOnFiles().inFolder('usecase/**')
    ).toPassAsync({ extendedDependencies: true })
  })

  it('domain は infrastructure を import しない', async () => {
    await expect(
      projectFiles().inFolder('domain/**').shouldNot().dependOnFiles().inFolder('infrastructure/**')
    ).toPassAsync({ extendedDependencies: true })
  })

  it('domain は presentation を import しない', async () => {
    await expect(
      projectFiles().inFolder('domain/**').shouldNot().dependOnFiles().inFolder('presentation/**')
    ).toPassAsync({ extendedDependencies: true })
  })

  it('usecase は infrastructure を import しない', async () => {
    await expect(
      projectFiles()
        .inFolder('usecase/**')
        .shouldNot()
        .dependOnFiles()
        .inFolder('infrastructure/**')
    ).toPassAsync({ extendedDependencies: true })
  })

  it('usecase は presentation を import しない', async () => {
    await expect(
      projectFiles().inFolder('usecase/**').shouldNot().dependOnFiles().inFolder('presentation/**')
    ).toPassAsync({ extendedDependencies: true })
  })
})
