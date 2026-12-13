module.exports = {
    apps: [
      {
        name: "safeexit",
        cwd: "./safeexit",
        script: "./safeexit/node_modules/next/dist/bin/next",
        args: "start",
        env: {
          NODE_ENV: "production"
        },
        env_file: "./.env"
      },
      {
        name: "backend",
        cwd: "./backend",
        script: "src/server.js",
        env: {
          NODE_ENV: "production"
        },
        env_file: "./.env"
      }
    ]
  };
  