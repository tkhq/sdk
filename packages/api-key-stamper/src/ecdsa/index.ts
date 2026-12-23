type Runtime = "browser" | "node" | "purejs";

export const signWithApiKeyEcdsa = async (
  input: {
    content: string;
    publicKey: string;
    privateKey: string;
  },
  runtime: Runtime,
): Promise<string> => {
  switch (runtime) {
    case "browser":
      return (await import("./web")).signWithApiKey(input);
    case "node":
      return (await import("./node")).signWithApiKey(input);
    case "purejs":
      return (await import("./purejs")).signWithApiKey(input);
    default:
      throw new Error(`Unsupported runtime: ${runtime}`);
  }
};
