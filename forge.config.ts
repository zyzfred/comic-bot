const config = {
  packagerConfig: {
    asar: true,
    name: "静态漫工作台",
    executableName: "静态漫工作台",
    appBundleId: "com.staticcomic.studio",
    appCategoryType: "public.app-category.video"
  },
  makers: [
    {
      name: "@electron-forge/maker-zip",
      platforms: ["darwin"]
    }
  ],
  plugins: [
    {
      name: "@electron-forge/plugin-vite",
      config: {
        concurrent: false,
        build: [
          {
            entry: "src/main.ts",
            config: "vite.main.config.ts"
          },
          {
            entry: "src/preload.ts",
            config: "vite.preload.config.ts"
          },
          {
            entry: "src/production-utility.ts",
            config: "vite.utility.config.ts"
          }
        ],
        renderer: [
          {
            name: "main_window",
            config: "vite.renderer.config.ts"
          }
        ]
      }
    }
  ]
};

export default config;
