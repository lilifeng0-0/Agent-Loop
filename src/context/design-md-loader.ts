import * as path from 'node:path'
import { parseFrontmatter } from './frontmatter-parser.js'
import type { ContextFileContent } from './types.js'
import { MAX_CONTEXT_FILE_SIZE, DESIGN_KEYWORDS } from './types.js'
import { PATHS } from '../config/paths.js'
import { traverseUp, loadFileWithLimit } from '../utils/file-utils.js'


export interface DesignMdLoaderConfig {
  maxFileSize?: number
  designKeywords?: readonly string[]
}

export class DesignMdLoader {
  private readonly maxFileSize: number
  private readonly designKeywordsLower: string[]

  constructor(config?: DesignMdLoaderConfig) {
    this.maxFileSize = config?.maxFileSize ?? MAX_CONTEXT_FILE_SIZE
    const keywords = config?.designKeywords ?? DESIGN_KEYWORDS
    this.designKeywordsLower = keywords.map(kw => kw.toLowerCase())
  }

  shouldLoad(userMessage: string): boolean {
    const lowerMessage = userMessage.toLowerCase()
    return this.designKeywordsLower.some(kw => lowerMessage.includes(kw))
  }

  async load(cwd: string): Promise<ContextFileContent[]> {
    const results: ContextFileContent[] = []
    const directories = traverseUp(cwd)

    for (const dir of directories) {
      const filePath = path.join(dir, 'DESIGN.md')
      const content = await this.loadFile(filePath)
      if (content) {
        results.push(content)
      }
    }

    const globalPath = PATHS.DESIGN_MD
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
      type: 'DESIGN.md',
      filePath,
      frontmatter,
      body: content,
      size,
      truncated,
    }
  }
}
