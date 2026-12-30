import { apiConfig } from "../config/apiConfig";
import axios from "axios";

export const SESSION_EXPIRED_EVENT = "auth:session-expired";

const isPublicAuthRequest = (url?: string): boolean => {
  return (url === "/authentication/auth/login" || url === "/authentication/auth/intranet-access");
};

const addAuthInterceptor = (client: ReturnType<typeof axios.create>) => {
  client.interceptors.request.use((config) => {

    if (isPublicAuthRequest(config.url)) {
      return config;
    }

    const token = localStorage.getItem("accessToken");

    if (token && !config.headers.Authorization) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    return config;
  });

  client.interceptors.response.use(
    (response) => response,

    (error) => {

      const status = error.response?.status;
      const url = error.config?.url;

      const currentToken = localStorage.getItem("accessToken");
      const requestAuthorization =
        error.config?.headers?.Authorization;

      if (status === 401 && currentToken && requestAuthorization === `Bearer ${currentToken}` && !isPublicAuthRequest(url) && url !== "/authentication/auth/logout") {
        window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
      }

      return Promise.reject(error);
    }
  );

  return client;
};

export const authApiClient = addAuthInterceptor(
  axios.create({
    baseURL: apiConfig.authBaseUrl,
  })
);

export const loansApiClient = addAuthInterceptor(
  axios.create({
    baseURL: apiConfig.loansBaseUrl,
  })
);

export const integrationApiClient = addAuthInterceptor(
  axios.create({
    baseURL: apiConfig.IntegrationBaseURL,
  })
);