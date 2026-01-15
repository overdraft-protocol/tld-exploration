import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'fs'
import path from 'path'
import { execSync } from 'child_process'

// Custom plugin to handle Regery API requests server-side using Newman
function regeryProxyPlugin() {
  return {
    name: 'regery-proxy',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url === '/api/regery/checkdomain' && req.method === 'POST') {
          let body = ''
          req.on('data', chunk => { body += chunk })
          req.on('end', async () => {
            try {
              // Read cookies from file if it exists
              let cookies = ''
              const cookiePath = path.resolve('regery-cookies.txt')
              
              if (fs.existsSync(cookiePath)) {
                cookies = fs.readFileSync(cookiePath, 'utf-8').trim()
              }
              
              // Create temp files for newman
              const tempEnvPath = path.resolve('temp-newman-env.json')
              const tempEnv = {
                id: "temp-env",
                name: "Regery Env",
                values: [
                  { key: "cookie", value: cookies, enabled: true },
                  { key: "body", value: body, enabled: true }
                ]
              }
              fs.writeFileSync(tempEnvPath, JSON.stringify(tempEnv))
              
              const collectionPath = path.resolve('regery-collection.json')
              
              console.log('[Regery] Using Newman...')
              console.log('[Regery] Cookie:', cookies)
              console.log('[Regery] Body:', body.substring(0, 100))
              
              // Write output to a temp file
              const tempOutputPath = path.resolve('temp-newman-output.json')
              
              // Run newman and capture output to file
              const newmanCmd = `npx newman run "${collectionPath}" -e "${tempEnvPath}" --reporters json --reporter-json-export "${tempOutputPath}"`
              
              try {
                execSync(newmanCmd, { 
                  encoding: 'utf-8', 
                  maxBuffer: 50 * 1024 * 1024,
                  cwd: path.resolve('.'),
                  stdio: ['pipe', 'pipe', 'pipe']
                })
              } catch (execErr) {
                // Newman may exit with non-zero even on HTTP errors, check if output exists
                console.log('[Regery] Newman exec error (may be OK):', execErr.message?.substring(0, 100))
              }
              
              // Read the output file
              if (fs.existsSync(tempOutputPath)) {
                const result = fs.readFileSync(tempOutputPath, 'utf-8')
                const newmanResult = JSON.parse(result)
                const response = newmanResult.run?.executions?.[0]?.response
                
                if (response) {
                  console.log('[Regery] Newman response status:', response.code)
                  const responseBody = response.stream ? Buffer.from(response.stream.data).toString() : ''
                  console.log('[Regery] Response preview:', responseBody.substring(0, 200))
                  
                  res.setHeader('Content-Type', 'application/json')
                  res.statusCode = response.code
                  res.end(responseBody)
                  
                  // Clean up
                  fs.unlinkSync(tempOutputPath)
                  fs.unlinkSync(tempEnvPath)
                  return
                }
                fs.unlinkSync(tempOutputPath)
              }
              
              fs.unlinkSync(tempEnvPath)
              throw new Error('No response from Newman')
            } catch (err) {
              console.error('Regery proxy error:', err.message)
              res.statusCode = 500
              res.end(JSON.stringify({ error: err.message }))
            }
          })
          return
        }
        next()
      })
    }
  }
}

export default defineConfig({
  plugins: [react(), regeryProxyPlugin()],
  server: {
    proxy: {
      '/api/whois': {
        target: 'https://domain-availability.whoisxmlapi.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/whois/, '/api/v1')
      }
    }
  }
})

