// 責務: レイヤー間・ファイル間に循環依存が無いことを機械的に保証する
// extendedDependencies: 既定では import 宣言しか依存に数えず、`export … from` と動的 import() の循環を見逃すため渡す

import { projectFiles } from 'archunit'

describe('循環依存', () => {
  it('ファイル間に循環依存が無い', async () => {
    await expect(projectFiles().inFolder('**').should().haveNoCycles()).toPassAsync({
      extendedDependencies: true
    })
  })
})
