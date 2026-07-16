import * as path from 'node:path'
import { parseFrontmatter } from './frontmatter-parser.js'
import type { ContextFileContent } from './types.js'
import { MAX_CONTEXT_FILE_SIZE, DEVELOP_KEYWORDS } from './types.js'
import { PATHS } from '../config/paths.js'
import { traverseUp, loadFileWithLimit } from '../utils/file-utils.js'


export interface DevelopMdLoaderConfig {
  maxFileSize?: number
  developKeywords?: readonly string[]
}

export class DevelopMdLoader {
  private readonly maxFileSize: number
  private readonly developKeywordsLower: string[]

  constructor(config?: DevelopMdLoaderConfig) {
    this.maxFileSize = config?.maxFileSize ?? MAX_CONTEXT_FILE_SIZE
    const keywords = config?.developKeywords ?? DEVELOP_KEYWORDS
    this.developKeywordsLower = keywords.map(kw => kw.toLowerCase())
  }

  shouldLoad(userMessage: string): boolean {
    const lowerMessage = userMessage.toLowerCase()
    return this.developKeywordsLower.some(kw => lowerMessage.includes(kw))
  }

  async load(cwd: string): Promise<ContextFileContent[]> {
    const results: ContextFileContent[] = []
    const directories = traverseUp(cwd)

    for (const dir of directories) {
      const filePath = path.join(dir, 'DEVELOP.md')
      const content = await this.loadFile(filePath)
      if (content) {
        results.push(content)
      }
    }

    const globalPath = PATHS.DEVELOP_MD
    const globalContent = await this.loadFile(globalPath)
    if (globalContent) {
      results.push(globalContent)
    }

    return results
  }

  private async loadFile(filePath: string): Promise<ContextFileContent | null> {
    const result = await loadFileWithLimit(filePath, this.maxFileSize)

    if (!result) {
      return null
    }

    const { body, size, truncated } = result

    const { frontmatter, content } = parseFrontmatter(body)

    return {
      type: 'DEVELOP.md',
      filePath,
      frontmatter,
      body: content,
      size,
      truncated,
    }
  }
}
